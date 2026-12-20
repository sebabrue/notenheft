/**
 * Deterministic Web Audio API playback engine matching backend/app/core/music_validator.py.
 * Features:
 *  - Audio output latency compensation so visual highlights match the heard beat exactly
 *  - Explicit count-in beat tracking (1..N) with NO bar prematurely highlighted
 *  - Seamless, sample-exact, flicker-free looping via continuous absolute-time lookahead queue
 *  - Deduplicated playhead emits (zero unnecessary 60fps React re-renders)
 */

import {
  barCapacityQuarters,
  eventDurationQuarters,
  type Bar,
  type Snippet,
} from '../types/music';

const PIANO_ANCHORS = [36, 39, 42, 45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84, 87, 90, 93, 96];

export interface PlayheadState {
  itemId: string | null;
  barNumber: number; // 0 = count-in, 1..N = bar
  eventId: string | null;
  countInBeat: number; // 1..countInTotal during count-in, 0 otherwise
  countInTotal: number;
  emptyBarBeat: number; // 1..emptyBarTotal during empty bar, 0 otherwise
  emptyBarTotal: number;
  isPlaying: boolean;
}

export const IDLE_PLAYHEAD: PlayheadState = {
  itemId: null,
  barNumber: 0,
  eventId: null,
  countInBeat: 0,
  countInTotal: 0,
  emptyBarBeat: 0,
  emptyBarTotal: 0,
  isPlaying: false,
};

interface TimelineNote {
  timeSec: number;
  durationSec: number;
  soundType: 'click_high' | 'click_low' | 'clap' | 'piano';
  midi?: number;
  velocity: number;
  barNumber: number;
  eventId: string | null;
  countInBeat: number;
  countInTotal: number;
  emptyBarBeat: number;
  emptyBarTotal: number;
}

interface VisualCue {
  absTimeSec: number;
  barNumber: number;
  eventId: string | null;
  countInBeat: number;
  countInTotal: number;
  emptyBarBeat: number;
  emptyBarTotal: number;
}

function expandBarRepeats(bars: Bar[]): Bar[] {
  const expanded: Bar[] = [];
  let sectionStart = 0;
  for (let i = 0; i < bars.length && expanded.length < 256; i++) {
    const bar = bars[i];
    if (bar.repeat_start) sectionStart = i;
    expanded.push(bar);
    if (bar.repeat_end) {
      const extra = Math.max(1, (bar.repeat_count || 2) - 1);
      const seg = bars.slice(sectionStart, i + 1);
      for (let r = 0; r < extra; r++) {
        for (const sb of seg) {
          if (expanded.length < 256) expanded.push(sb);
        }
      }
      sectionStart = i + 1;
    }
  }
  return expanded;
}

function buildTimeline(item: Snippet, overrideBpm?: number, overrideCountIn?: number): {
  events: TimelineNote[];
  totalSec: number;
} {
  const bpm = overrideBpm ?? item.bpm;
  const countIn = overrideCountIn ?? item.count_in_bars;
  const secPerQuarter = 60 / bpm;
  const events: TimelineNote[] = [];
  let cursorQ = 0;

  if (countIn > 0) {
    const beatStep = 4 / item.time_signature.denominator;
    const totalBeats = item.time_signature.numerator;
    for (let c = 0; c < countIn; c++) {
      for (let b = 0; b < totalBeats; b++) {
        events.push({
          timeSec: cursorQ * secPerQuarter,
          durationSec: 0.12,
          soundType: b === 0 ? 'click_high' : 'click_low',
          velocity: b === 0 ? 0.85 : 0.6,
          barNumber: 0,
          eventId: null,
          countInBeat: b + 1,
          countInTotal: totalBeats,
          emptyBarBeat: 0,
          emptyBarTotal: 0,
        });
        cursorQ += beatStep;
      }
    }
  }

  const expanded = expandBarRepeats(item.bars);
  const activeTies = new Map<number, TimelineNote>();

  for (const bar of expanded) {
    const ts = bar.time_signature_override ?? item.time_signature;
    const cap = barCapacityQuarters(ts);

    if (bar.status === 'empty_bar' || bar.events.length === 0) {
      activeTies.clear();
      const beatStep = 4 / ts.denominator;
      for (let b = 0; b < ts.numerator; b++) {
        const t = (cursorQ + b * beatStep) * secPerQuarter;
        events.push({
          timeSec: t,
          durationSec: 0.12,
          soundType:
            item.empty_bar_behavior === 'metronome_click'
              ? b === 0
                ? 'click_high'
                : 'click_low'
              : 'click_low',
          velocity:
            item.empty_bar_behavior === 'metronome_click'
              ? b === 0
                ? 0.55
                : 0.36
              : 0.0,
          barNumber: bar.bar_number,
          eventId: null,
          countInBeat: 0,
          countInTotal: 0,
          emptyBarBeat: b + 1,
          emptyBarTotal: ts.numerator,
        });
      }
      cursorQ += cap;
      continue;
    }

    const barStartQ = cursorQ;
    let elapsed = 0;

    for (const ev of bar.events) {
      const durQ = eventDurationQuarters(ev);
      const t = cursorQ * secPerQuarter;
      const durSec = durQ * secPerQuarter;

      if (ev.kind === 'rest') {
        activeTies.clear();
        events.push({
          timeSec: t,
          durationSec: durSec,
          soundType: 'click_low',
          velocity: 0,
          barNumber: bar.bar_number,
          eventId: ev.id,
          countInBeat: 0,
          countInTotal: 0,
          emptyBarBeat: 0,
          emptyBarTotal: 0,
        });
      } else {
        const vel = ev.accent || elapsed === 0 ? 0.95 : 0.8;
        if (item.playback_mode === 'clap') {
          const prev = activeTies.get(-1);
          if (prev) {
            prev.durationSec += durSec;
            events.push({
              timeSec: t,
              durationSec: durSec,
              soundType: 'click_low',
              velocity: 0,
              barNumber: bar.bar_number,
              eventId: ev.id,
              countInBeat: 0,
              countInTotal: 0,
              emptyBarBeat: 0,
              emptyBarTotal: 0,
            });
            if (!ev.tie_to_next) activeTies.delete(-1);
          } else {
            const note: TimelineNote = {
              timeSec: t,
              durationSec: Math.max(0.15, durSec),
              soundType: 'clap',
              velocity: vel,
              barNumber: bar.bar_number,
              eventId: ev.id,
              countInBeat: 0,
              countInTotal: 0,
              emptyBarBeat: 0,
              emptyBarTotal: 0,
            };
            events.push(note);
            if (ev.tie_to_next) activeTies.set(-1, note);
          }
        } else {
          const pitches = ev.pitches.length > 0 ? ev.pitches : [60];
          const nextTies = new Map<number, TimelineNote>();
          let emittedVisual = false;
          for (const midi of pitches) {
            const prev = activeTies.get(midi);
            if (prev) {
              prev.durationSec += durSec;
              if (ev.tie_to_next) nextTies.set(midi, prev);
            } else {
              const note: TimelineNote = {
                timeSec: t,
                durationSec: Math.max(0.08, durSec),
                soundType: 'piano',
                midi,
                velocity: vel,
                barNumber: bar.bar_number,
                eventId: ev.id,
                countInBeat: 0,
                countInTotal: 0,
                emptyBarBeat: 0,
                emptyBarTotal: 0,
              };
              events.push(note);
              emittedVisual = true;
              if (ev.tie_to_next) nextTies.set(midi, note);
            }
          }
          if (!emittedVisual) {
            events.push({
              timeSec: t,
              durationSec: durSec,
              soundType: 'click_low',
              velocity: 0,
              barNumber: bar.bar_number,
              eventId: ev.id,
              countInBeat: 0,
              countInTotal: 0,
              emptyBarBeat: 0,
              emptyBarTotal: 0,
            });
          }
          activeTies.clear();
          nextTies.forEach((v, k) => activeTies.set(k, v));
        }
      }

      cursorQ += durQ;
      elapsed += durQ;
    }

    if (!bar.is_anacrusis && elapsed < cap) {
      cursorQ = barStartQ + cap;
    }
  }

  return { events, totalSec: Math.max(0.25, cursorQ * secPerQuarter) };
}

class MusicAudioEngine {
  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private loadingPromises = new Map<string, Promise<AudioBuffer>>();
  private activeSources = new Set<AudioBufferSourceNode>();
  private schedulerTimer: number | null = null;
  private rafId: number | null = null;

  private currentItem: Snippet | null = null;
  private currentBpm = 60;
  private currentCountIn = 1;
  private loop = false;

  // Current cycle being fed into the audio scheduler
  private timeline: TimelineNote[] = [];
  private loopTemplate: { events: TimelineNote[]; totalSec: number } | null = null;
  private totalSec = 0;
  private cycleStartCtxTime = 0;
  private nextEventIdx = 0;
  private playbackEndCtxTime: number | null = null;

  // Continuous absolute-time visual cue queue -> zero flicker across loop seams!
  private visualCues: VisualCue[] = [];
  private isPlaying = false;
  private playSessionSeq = 0;
  private lastHeardNow = 0;
  private lastEmittedKey = '';
  private listeners = new Set<(state: PlayheadState) => void>();

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
    }
    return this.ctx;
  }

  /**
   * Safari macOS/iOS CoreAudio warm-up:
   * Resumes the context (must be initiated synchronously in the user click gesture!),
   * fires a 1-sample silent buffer to wake the audio HAL, and waits until ctx.currentTime
   * actually begins advancing before Beat 1 is scheduled.
   */
  private async warmUpAudioContext(ctx: AudioContext): Promise<void> {
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // ignore if already running
      }
    }

    // Play an inaudible 1-sample buffer to force CoreAudio hardware wake-up on Safari
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore
    }

    // Wait up to 250ms until the hardware audio clock is genuinely advancing
    const t0 = ctx.currentTime;
    const deadline = performance.now() + 250;
    while (performance.now() < deadline) {
      if (ctx.state === 'running' && ctx.currentTime > t0 + 0.005) {
        break;
      }
      await new Promise((r) => setTimeout(r, 12));
    }
  }

  async preloadCoreSamples(): Promise<void> {
    try {
      await Promise.all(['click_high', 'click_low', 'clap'].map((n) => this.loadSample(n)));
    } catch {
      // ignore background preload failure
    }
  }

  private async loadSample(name: string): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(name);
    if (cached) return cached;
    const inflight = this.loadingPromises.get(name);
    if (inflight) return inflight;

    const ctx = this.ensureContext();
    const p = fetch(`/api/v1/samples/${name}.wav?v=3`)
      .then((r) => {
        if (!r.ok) throw new Error(`Sample ${name} konnte nicht geladen werden`);
        return r.arrayBuffer();
      })
      .then((ab) => ctx.decodeAudioData(ab))
      .then((buf) => {
        this.bufferCache.set(name, buf);
        this.loadingPromises.delete(name);
        return buf;
      });
    this.loadingPromises.set(name, p);
    return p;
  }

  private nearestAnchor(midi: number): number {
    return PIANO_ANCHORS.reduce((best, cand) =>
      Math.abs(cand - midi) < Math.abs(best - midi) ? cand : best
    );
  }

  async preloadForItem(item: Snippet): Promise<void> {
    const needed = new Set<string>(['click_high', 'click_low', 'clap']);
    if (item.playback_mode === 'piano') {
      for (const bar of item.bars) {
        for (const ev of bar.events) {
          for (const midi of ev.pitches.length ? ev.pitches : [60]) {
            needed.add(`piano_${this.nearestAnchor(midi)}`);
          }
        }
      }
    }
    await Promise.all(Array.from(needed).map((n) => this.loadSample(n)));
  }

  async previewNote(midi: number, mode: 'clap' | 'piano' = 'piano'): Promise<void> {
    const ctx = this.ensureContext();
    if (mode === 'clap') {
      const buf = await this.loadSample('clap');
      this.triggerBuffer(ctx, buf, ctx.currentTime + 0.01, 0.3, 0.85, 1.0);
      return;
    }
    const anchor = this.nearestAnchor(midi);
    const buf = await this.loadSample(`piano_${anchor}`);
    const rate = Math.pow(2, (midi - anchor) / 12);
    this.triggerBuffer(ctx, buf, ctx.currentTime + 0.01, 0.7, 0.85, rate);
  }

  private triggerBuffer(
    ctx: AudioContext,
    buf: AudioBuffer,
    when: number,
    durationSec: number,
    velocity: number,
    playbackRate: number
  ): void {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = playbackRate;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(velocity, when);
    const stopAt = when + durationSec + 0.14;
    if (durationSec > 0.05 && buf.duration / playbackRate > durationSec) {
      gain.gain.setValueAtTime(velocity, when + durationSec);
      gain.gain.exponentialRampToValueAtTime(0.001, stopAt);
    }

    src.connect(gain);
    gain.connect(ctx.destination);
    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
    };
    src.start(when);
    if (buf.duration / playbackRate > durationSec + 0.15) {
      src.stop(stopAt + 0.02);
    }
  }

  subscribe(fn: (state: PlayheadState) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emitIfChanged(state: PlayheadState): void {
    const key = `${state.itemId}|${state.barNumber}|${state.eventId}|${state.countInBeat}|${state.emptyBarBeat}|${state.isPlaying}`;
    if (key === this.lastEmittedKey) return;
    this.lastEmittedKey = key;
    this.listeners.forEach((fn) => fn(state));
  }

  async play(
    item: Snippet,
    opts?: { bpm?: number; loop?: boolean; countInBars?: number }
  ): Promise<void> {
    this.stop();
    const session = ++this.playSessionSeq;

    // IMPORTANT for Safari: create & kick off resume() synchronously inside the click handler!
    const ctx = this.ensureContext();
    const resumePromise = ctx.state === 'suspended' ? ctx.resume().catch(() => {}) : Promise.resolve();

    await Promise.all([resumePromise, this.preloadForItem(item)]);
    await this.warmUpAudioContext(ctx);

    // If user clicked Stop or Play again while loading/warming up, abort cleanly
    if (session !== this.playSessionSeq) return;

    this.currentItem = item;
    this.currentBpm = opts?.bpm ?? item.bpm;
    this.currentCountIn = opts?.countInBars ?? item.count_in_bars;
    this.loop = opts?.loop ?? false;

    const built = buildTimeline(item, this.currentBpm, this.currentCountIn);
    this.timeline = built.events;
    this.totalSec = built.totalSec;
    this.loopTemplate = buildTimeline(item, this.currentBpm, 0);

    // Generous 140ms initial schedule lead after hardware warm-up so Safari never drops/delays Beat 1
    this.cycleStartCtxTime = ctx.currentTime + 0.14;
    this.nextEventIdx = 0;
    this.playbackEndCtxTime = this.loop ? null : this.cycleStartCtxTime + this.totalSec;
    this.visualCues = [];
    this.lastHeardNow = 0;
    this.isPlaying = true;
    this.lastEmittedKey = '';

    this.emitIfChanged({
      itemId: item.id,
      barNumber: 0,
      eventId: null,
      countInBeat: 0,
      countInTotal: this.currentCountIn > 0 ? item.time_signature.numerator : 0,
      emptyBarBeat: 0,
      emptyBarTotal: 0,
      isPlaying: true,
    });

    this.schedulerTimer = window.setInterval(() => this.scheduleAhead(), 20);
    this.scheduleAhead();
    this.tickPlayhead();
  }

  setLoop(loop: boolean): void {
    this.loop = loop;
    if (this.isPlaying) {
      this.playbackEndCtxTime = loop ? null : this.cycleStartCtxTime + this.totalSec;
    }
  }

  stop(): void {
    this.playSessionSeq++;
    if (this.schedulerTimer !== null) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // already ended
      }
    }
    this.activeSources.clear();
    this.visualCues = [];
    this.lastHeardNow = 0;
    const wasPlaying = this.isPlaying;
    this.isPlaying = false;
    this.currentItem = null;
    if (wasPlaying) {
      this.emitIfChanged(IDLE_PLAYHEAD);
    }
  }

  private getOutputLatencySec(): number {
    if (!this.ctx) return 0;
    const c = this.ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
    const raw =
      (typeof c.outputLatency === 'number' && c.outputLatency > 0 ? c.outputLatency : 0) ||
      (typeof c.baseLatency === 'number' && c.baseLatency > 0 ? c.baseLatency : 0);
    return Math.max(0, Math.min(0.25, raw));
  }

  /**
   * Returns the exact audio context time currently exiting the physical speakers.
   * Uses getOutputTimestamp() (supported on Safari macOS/iOS, Chrome, Firefox)
   * which accurately reflects CoreAudio & Bluetooth latency where outputLatency is 0 on Safari.
   */
  private getHeardContextTime(): number {
    if (!this.ctx) return 0;
    let heard = Math.max(0, this.ctx.currentTime - this.getOutputLatencySec());

    if (typeof this.ctx.getOutputTimestamp === 'function') {
      try {
        const ts = this.ctx.getOutputTimestamp();
        if (ts && typeof ts.contextTime === 'number' && Number.isFinite(ts.contextTime) && ts.contextTime > 0) {
          let candidate = ts.contextTime;
          if (typeof ts.performanceTime === 'number' && ts.performanceTime > 0) {
            const deltaSec = (performance.now() - ts.performanceTime) / 1000;
            if (deltaSec >= 0 && deltaSec <= 0.08) {
              candidate += deltaSec;
            }
          }
          // Sanity check: output timestamp must not be wildly divergent from currentTime
          if (candidate <= this.ctx.currentTime + 0.02 && this.ctx.currentTime - candidate < 0.8) {
            heard = candidate;
          }
        }
      } catch {
        // fallback to currentTime - outputLatency
      }
    }

    // Keep monotonically non-decreasing during playback to prevent backward visual jitter
    if (heard >= this.lastHeardNow) {
      this.lastHeardNow = heard;
    }
    return this.lastHeardNow;
  }

  private scheduleAhead(): void {
    if (!this.isPlaying || !this.ctx) return;
    const lookahead = 0.14;
    const horizon = this.ctx.currentTime + lookahead;

    // Continuously advance into the next loop cycle inside the lookahead window -> zero gap, zero flicker!
    for (let guard = 0; guard < 4; guard++) {
      while (this.nextEventIdx < this.timeline.length) {
        const ev = this.timeline[this.nextEventIdx];
        const when = this.cycleStartCtxTime + ev.timeSec;
        if (when > horizon) return;

        if (ev.velocity > 0.001) {
          if (ev.soundType === 'piano') {
            const midi = ev.midi ?? 60;
            const anchor = this.nearestAnchor(midi);
            const buf = this.bufferCache.get(`piano_${anchor}`);
            if (buf) {
              const rate = Math.pow(2, (midi - anchor) / 12);
              this.triggerBuffer(
                this.ctx,
                buf,
                Math.max(this.ctx.currentTime, when),
                ev.durationSec,
                ev.velocity,
                rate
              );
            }
          } else {
            const buf = this.bufferCache.get(ev.soundType);
            if (buf) {
              this.triggerBuffer(this.ctx, buf, Math.max(this.ctx.currentTime, when), 0.25, ev.velocity, 1.0);
            }
          }
        }

        this.visualCues.push({
          absTimeSec: when,
          barNumber: ev.barNumber,
          eventId: ev.eventId,
          countInBeat: ev.countInBeat,
          countInTotal: ev.countInTotal,
          emptyBarBeat: ev.emptyBarBeat,
          emptyBarTotal: ev.emptyBarTotal,
        });

        this.nextEventIdx++;
      }

      // All events of current cycle are scheduled; if looping and next downbeat is within lookahead, seamlessly roll over!
      const cycleEnd = this.cycleStartCtxTime + this.totalSec;
      if (this.loop && this.loopTemplate && cycleEnd <= horizon) {
        this.cycleStartCtxTime = cycleEnd;
        this.timeline = this.loopTemplate.events;
        this.totalSec = this.loopTemplate.totalSec;
        this.nextEventIdx = 0;
        this.playbackEndCtxTime = null;
        continue;
      }
      break;
    }

    // Stop cleanly when non-looping playback reaches its exact heard end
    const heardNow = this.getHeardContextTime();
    if (!this.loop && this.playbackEndCtxTime !== null && heardNow >= this.playbackEndCtxTime) {
      this.stop();
    }
  }

  private tickPlayhead(): void {
    if (!this.isPlaying || !this.ctx || !this.currentItem) return;
    const heardNow = this.getHeardContextTime();

    let matchedIdx = -1;
    for (let i = this.visualCues.length - 1; i >= 0; i--) {
      if (this.visualCues[i].absTimeSec <= heardNow) {
        matchedIdx = i;
        break;
      }
    }

    if (matchedIdx >= 0) {
      const cue = this.visualCues[matchedIdx];
      this.emitIfChanged({
        itemId: this.currentItem.id,
        barNumber: cue.barNumber,
        eventId: cue.eventId,
        countInBeat: cue.countInBeat,
        countInTotal: cue.countInTotal,
        emptyBarBeat: cue.emptyBarBeat,
        emptyBarTotal: cue.emptyBarTotal,
        isPlaying: true,
      });

      // Prune old cues safely behind the playhead so long loops stay O(1) memory
      if (matchedIdx > 8) {
        this.visualCues.splice(0, matchedIdx - 2);
      }
    }

    this.rafId = requestAnimationFrame(() => this.tickPlayhead());
  }
}

export const audioEngine = new MusicAudioEngine();
