import React, { useCallback, useEffect, useState } from 'react';
import {
  Eraser,
  GraduationCap,
  Hand,
  LogIn,
  Music,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Square,
  Timer,
  Trash2,
} from 'lucide-react';
import { audioEngine, IDLE_PLAYHEAD, type PlayheadState } from '../audio/engine';
import {
  barCapacityQuarters,
  barTotalQuarters,
  makeEventId,
  midiToPitchName,
  type Bar,
  type DurationBase,
  type MusicEvent,
  type Snippet,
} from '../types/music';
import { DaisyDoodle, MeadowCornerDoodle, PencilStripe } from './FloralDecor';
import { StaffNotation } from './StaffNotation';

const STORAGE_KEY = 'notenheft_student_snippets_v1';

const TIME_SIGS: { label: string; num: number; den: 2 | 4 | 8 | 16 }[] = [
  { label: '2/4', num: 2, den: 4 },
  { label: '3/4', num: 3, den: 4 },
  { label: '4/4', num: 4, den: 4 },
  { label: '6/8', num: 6, den: 8 },
];

// Kindgerechte Klaviatur: C4 (60) .. C6 (84)
const STUDENT_PIANO_KEYS = Array.from({ length: 25 }, (_, i) => {
  const midi = 60 + i;
  const name = midiToPitchName(midi);
  return { midi, name, isSharp: name.includes('#') };
});

function createEvent(duration_base: DurationBase, opts?: Partial<MusicEvent>): MusicEvent {
  return {
    id: makeEventId(),
    kind: opts?.kind ?? 'note',
    duration_base,
    dots: opts?.dots ?? 0,
    tuplet: opts?.tuplet ?? null,
    pitches: opts?.pitches ?? [],
    pitch_names: opts?.pitch_names ?? [],
    tie_to_next: false,
    accent: false,
    lyric: null,
  };
}

function makeBlankStudentSnippet(index: number): Snippet {
  const now = new Date().toISOString();
  return {
    id: `student-${makeEventId()}`,
    folder_id: null,
    title: `Mein Takt ${index}`,
    image_url: null,
    playback_mode: 'clap',
    staff_type: 'rhythm_1line',
    key_signature: 'C',
    time_signature: { numerator: 4, denominator: 4 },
    bpm: 60,
    count_in_bars: 1,
    empty_bar_behavior: 'metronome_click',
    warnings: [],
    render_hash: '',
    bars: [1, 2, 3, 4].map((n) => ({
      bar_number: n,
      status: 'empty_bar',
      is_anacrusis: false,
      time_signature_override: null,
      repeat_start: false,
      repeat_end: false,
      repeat_count: 2,
      validation_message: null,
      events: [],
    })),
    created_at: now,
    updated_at: now,
  };
}

function recomputeBars(s: Snippet): Snippet {
  return {
    ...s,
    bars: s.bars.map((b, idx) => {
      const ts = b.time_signature_override ?? s.time_signature;
      const cap = barCapacityQuarters(ts);
      const tot = barTotalQuarters(b);
      let status: Bar['status'] = 'playable';
      if (b.events.length === 0) status = 'empty_bar';
      else if (Math.abs(tot - cap) < 1e-4) status = 'playable';
      else if (tot < cap) status = 'incomplete';
      else status = 'overflow';
      return { ...b, bar_number: idx + 1, status };
    }),
  };
}

function loadSessionSnippets(): Snippet[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(recomputeBars);
      }
    }
  } catch {
    // ignore storage errors
  }
  return [makeBlankStudentSnippet(1)];
}

interface StudentWorkspaceProps {
  onBackToLogin: () => void;
}

export const StudentWorkspace: React.FC<StudentWorkspaceProps> = ({ onBackToLogin }) => {
  const [snippets, setSnippets] = useState<Snippet[]>(() => loadSessionSnippets());
  const [currentId, setCurrentId] = useState<string>(() => loadSessionSnippets()[0].id);
  const [history, setHistory] = useState<Snippet[]>([]);
  const [selectedBarIdx, setSelectedBarIdx] = useState(0);
  const [selectedEventIdx, setSelectedEventIdx] = useState<number | null>(null);
  const [activePitch, setActivePitch] = useState(60);
  const [loop, setLoop] = useState(false);
  const [playhead, setPlayhead] = useState<PlayheadState>(IDLE_PLAYHEAD);

  const current = snippets.find((s) => s.id === currentId) ?? snippets[0];

  useEffect(() => {
    void audioEngine.preloadCoreSamples();
    return audioEngine.subscribe(setPlayhead);
  }, []);

  // Temporäres Speichern nur für diese Browser-Sitzung (sessionStorage)
  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(snippets));
    } catch {
      // ignore quota errors
    }
  }, [snippets]);

  const mutateCurrent = useCallback(
    (updater: (prev: Snippet) => Snippet) => {
      setSnippets((prevList) =>
        prevList.map((item) => {
          if (item.id !== current.id) return item;
          setHistory((h) => [...h.slice(-15), item]);
          return recomputeBars(updater(JSON.parse(JSON.stringify(item))));
        })
      );
    },
    [current.id]
  );

  const appendEvents = useCallback(
    (eventsToAdd: MusicEvent[]) => {
      mutateCurrent((s) => {
        const bar = s.bars[selectedBarIdx] ?? s.bars[0];
        if (!bar) return s;
        const prepared = eventsToAdd.map((ev) =>
          ev.kind === 'note' && s.playback_mode === 'piano' && ev.pitches.length === 0
            ? { ...ev, pitches: [activePitch], pitch_names: [midiToPitchName(activePitch)] }
            : ev
        );
        bar.events.push(...prepared);
        return s;
      });
      setSelectedEventIdx(null);
    },
    [mutateCurrent, selectedBarIdx, activePitch]
  );

  const removeLastOrSelected = useCallback(() => {
    mutateCurrent((s) => {
      const bar = s.bars[selectedBarIdx];
      if (!bar || bar.events.length === 0) return s;
      if (selectedEventIdx !== null && selectedEventIdx < bar.events.length) {
        bar.events.splice(selectedEventIdx, 1);
      } else {
        bar.events.pop();
      }
      return s;
    });
    setSelectedEventIdx(null);
  }, [mutateCurrent, selectedBarIdx, selectedEventIdx]);

  const toggleDot = useCallback(() => {
    mutateCurrent((s) => {
      const bar = s.bars[selectedBarIdx];
      if (!bar || bar.events.length === 0) return s;
      const idx = selectedEventIdx ?? bar.events.length - 1;
      const ev = bar.events[idx];
      if (ev) ev.dots = ev.dots === 1 ? 0 : 1;
      return s;
    });
  }, [mutateCurrent, selectedBarIdx, selectedEventIdx]);

  // Tastenkürzel (Leertaste + einfache Zifferntasten)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.ctrlKey || e.metaKey) return;

      if (e.key === ' ') {
        e.preventDefault();
        if (playhead.isPlaying && playhead.itemId === current.id) audioEngine.stop();
        else void audioEngine.play(current, { loop });
      } else if (e.key === '1') appendEvents([createEvent(1)]);
      else if (e.key === '2') appendEvents([createEvent(2)]);
      else if (e.key === '4') appendEvents([createEvent(4)]);
      else if (e.key === '8') appendEvents([createEvent(8)]);
      else if (e.key === '6') appendEvents([createEvent(16)]);
      else if (e.key.toLowerCase() === 'r') appendEvents([createEvent(4, { kind: 'rest' })]);
      else if (e.key === '.') toggleDot();
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        removeLastOrSelected();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [current, playhead, loop, appendEvents, toggleDot, removeLastOrSelected]);

  const handlePianoClick = (midi: number) => {
    setActivePitch(midi);
    void audioEngine.previewNote(midi, 'piano');
    const bar = current.bars[selectedBarIdx];
    if (bar && selectedEventIdx !== null && bar.events[selectedEventIdx]?.kind === 'note') {
      mutateCurrent((s) => {
        const ev = s.bars[selectedBarIdx].events[selectedEventIdx];
        ev.pitches = [midi];
        ev.pitch_names = [midiToPitchName(midi)];
        return s;
      });
    } else {
      appendEvents([createEvent(4, { pitches: [midi], pitch_names: [midiToPitchName(midi)] })]);
    }
  };

  const handleNewSnippet = () => {
    audioEngine.stop();
    const fresh = makeBlankStudentSnippet(snippets.length + 1);
    setSnippets((prev) => [fresh, ...prev]);
    setCurrentId(fresh.id);
    setHistory([]);
    setSelectedBarIdx(0);
    setSelectedEventIdx(null);
  };

  const handleDeleteSnippet = (id: string) => {
    audioEngine.stop();
    setSnippets((prev) => {
      const rest = prev.filter((s) => s.id !== id);
      if (rest.length === 0) {
        const fresh = makeBlankStudentSnippet(1);
        setCurrentId(fresh.id);
        return [fresh];
      }
      if (currentId === id) setCurrentId(rest[0].id);
      return rest;
    });
    setSelectedBarIdx(0);
    setSelectedEventIdx(null);
  };

  const isPlayingCurrent = playhead.isPlaying && playhead.itemId === current.id;
  const isCountingIn = isPlayingCurrent && playhead.barNumber === 0 && playhead.countInTotal > 0;
  const activeBar = current.bars[selectedBarIdx] ?? current.bars[0];
  const fillQ = activeBar ? barTotalQuarters(activeBar) : 0;
  const capQ = barCapacityQuarters(current.time_signature);

  return (
    <div className="min-h-screen pb-14">
      <PencilStripe />

      {/* Freundlicher, reduzierter Schüler-Header */}
      <header className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 pt-5 pb-4">
        <div className="flex items-center gap-3">
          <DaisyDoodle className="h-11 w-11 shrink-0" />
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-[#2F2A24] sm:text-3xl">
                Notenheft
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#E2B543] bg-[#FFF5CC] px-2.5 py-0.5 text-[11px] font-extrabold text-[#7A5409]">
                <GraduationCap className="h-3.5 w-3.5" />
                Schüler:innen
              </span>
            </div>
            <p className="text-xs font-semibold text-[#7A6B57]">
              Baue deinen eigenen Takt und klatsch ihn ab (wird nur für diese Sitzung gemerkt)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleNewSnippet}
            className="school-btn inline-flex items-center gap-1.5 rounded-xl border-2 border-[#437857] bg-[#55946D] px-3.5 py-2 text-xs font-extrabold text-white shadow-[0_2px_0_#3A694C] hover:bg-[#49835F]"
          >
            <Plus className="h-4 w-4" />
            Neuer Takt
          </button>
          <button
            type="button"
            onClick={() => {
              audioEngine.stop();
              onBackToLogin();
            }}
            className="school-btn inline-flex items-center gap-1.5 rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] px-3 py-2 text-xs font-bold text-[#5A4D3E] hover:bg-[#FFF5DC]"
          >
            <LogIn className="h-3.5 w-3.5 text-[#5B8FB9]" />
            Lehrperson
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4">
        <section className="paper-card relative rounded-3xl p-4 sm:p-6">
          <MeadowCornerDoodle className="pointer-events-none absolute top-2 right-3 hidden h-12 w-20 opacity-70 sm:block" />

          {/* Takt-Name */}
          <div className="mb-4 pr-0 sm:pr-20">
            <input
              type="text"
              value={current.title}
              onChange={(e) => {
                const val = e.target.value;
                mutateCurrent((s) => ({ ...s, title: val }));
              }}
              placeholder="Name für deinen Takt…"
              aria-label="Name des Takts"
              className="font-serif-book w-full max-w-md rounded-xl border-2 border-transparent bg-transparent px-2 py-1 text-xl font-bold text-[#2F2A24] transition hover:border-[#E5DAC4] hover:bg-[#FAF4E6] focus:border-[#55946D] focus:bg-[#FFFDF8] focus:outline-hidden"
            />
          </div>

          {/* Vereinfachte Abspiel-Leiste (kein Download, kein Upload!) */}
          <div className="mb-5 flex flex-wrap items-center gap-2 rounded-2xl border-2 border-[#CFE2D4] bg-[#F2F9F4] px-2.5 py-2">
            <button
              type="button"
              onClick={() => {
                if (isPlayingCurrent) audioEngine.stop();
                else void audioEngine.play(current, { loop });
              }}
              className={`school-btn inline-flex w-32 shrink-0 items-center justify-center gap-1.5 rounded-xl border-2 px-3 py-2 text-xs font-extrabold text-white ${
                isPlayingCurrent
                  ? 'border-[#B84C35] bg-[#D66853] shadow-[0_3px_0_#A13E29] hover:bg-[#C65B46]'
                  : 'border-[#336B4A] bg-[#468761] shadow-[0_3px_0_#2A593D] hover:bg-[#3C7855]'
              }`}
            >
              {isPlayingCurrent ? (
                <Square className="h-3.5 w-3.5 fill-current" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
              {isPlayingCurrent ? 'Stopp' : 'Abspielen'}
            </button>

            {/* Klatschen / Klavier */}
            <div className="inline-flex shrink-0 overflow-hidden rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] text-xs font-extrabold">
              <button
                type="button"
                onClick={() =>
                  mutateCurrent((s) => ({
                    ...s,
                    playback_mode: 'clap',
                    staff_type: 'rhythm_1line',
                  }))
                }
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 transition ${
                  current.playback_mode === 'clap'
                    ? 'bg-[#EBB844] text-[#3B2A07]'
                    : 'text-[#6A5E4F] hover:bg-[#FAF3E3]'
                }`}
              >
                <Hand className="h-3.5 w-3.5" />
                Klatschen
              </button>
              <button
                type="button"
                onClick={() =>
                  mutateCurrent((s) => ({
                    ...s,
                    playback_mode: 'piano',
                    staff_type: 'treble_5line',
                  }))
                }
                className={`inline-flex items-center gap-1 border-l-2 border-[#D8CBB3] px-2.5 py-1.5 transition ${
                  current.playback_mode === 'piano'
                    ? 'bg-[#5B8FB9] text-white'
                    : 'text-[#6A5E4F] hover:bg-[#FAF3E3]'
                }`}
              >
                <Music className="h-3.5 w-3.5" />
                Klavier
              </button>
            </div>

            {/* Tempo */}
            <div className="flex shrink-0 items-center gap-1.5 rounded-xl border-2 border-[#D8CBB3] bg-[#FFFDF8] px-2.5 py-1.5">
              <span className="text-[11px] font-bold text-[#7A6B57]">Tempo</span>
              <input
                type="range"
                min={40}
                max={160}
                step={2}
                value={current.bpm}
                onChange={(e) => {
                  const bpm = Number(e.target.value);
                  mutateCurrent((s) => ({ ...s, bpm }));
                }}
                className="h-1.5 w-20 cursor-pointer accent-[#468761]"
              />
              <span className="w-12 text-right font-mono text-[11px] font-extrabold text-[#2F2A24]">
                {current.bpm} BPM
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                const next = !loop;
                setLoop(next);
                if (isPlayingCurrent) audioEngine.setLoop(next);
              }}
              className={`school-btn inline-flex shrink-0 items-center gap-1 rounded-xl border-2 px-2.5 py-1.5 text-xs font-bold ${
                loop
                  ? 'border-[#8D6FB0] bg-[#EFE8F8] text-[#5C3F80]'
                  : 'border-[#D8CBB3] bg-[#FFFDF8] text-[#6A5E4F] hover:bg-[#FAF3E3]'
              }`}
            >
              <Repeat className="h-3.5 w-3.5" />
              Loop
            </button>

            <button
              type="button"
              onClick={() =>
                mutateCurrent((s) => ({
                  ...s,
                  count_in_bars: s.count_in_bars > 0 ? 0 : 1,
                }))
              }
              className={`school-btn inline-flex shrink-0 items-center gap-1 rounded-xl border-2 px-2.5 py-1.5 text-xs font-bold ${
                current.count_in_bars > 0
                  ? 'border-[#5E9E75] bg-[#E3F3E8] text-[#2F6344]'
                  : 'border-[#D8CBB3] bg-[#FFFDF8] text-[#6A5E4F] hover:bg-[#FAF3E3]'
              }`}
            >
              <Timer className="h-3.5 w-3.5" />
              Vorzähler
            </button>
          </div>

          {/* Kinder-Vorzähler */}
          {isCountingIn && (
            <div className="mb-4 flex flex-wrap items-center justify-center gap-3 rounded-2xl border-2 border-[#EBB844] bg-[#FFF6CC] px-4 py-3 shadow-xs">
              <span className="text-sm font-extrabold uppercase tracking-wide text-[#8A5E0E]">
                Einzählen:
              </span>
              <div className="flex items-center gap-2.5">
                {Array.from({ length: playhead.countInTotal }, (_, i) => {
                  const num = i + 1;
                  const active = num === playhead.countInBeat;
                  const passed = playhead.countInBeat > num;
                  return (
                    <div
                      key={num}
                      className={`flex h-11 w-11 items-center justify-center rounded-full border-2 text-lg font-extrabold transition-all duration-75 ${
                        active
                          ? 'scale-120 border-[#B83924] bg-[#D6452E] text-white shadow-md'
                          : passed
                          ? 'border-[#5E9E75] bg-[#D9F0E1] text-[#2E6242]'
                          : 'border-[#DFC57A] bg-[#FFFDF8] text-[#9A7E3A]'
                      }`}
                    >
                      {num}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Notenzeile */}
          <div className="mb-5">
            <div className="mb-2 flex items-center justify-between text-xs font-bold text-[#6E604F]">
              <span className="rounded-full bg-[#E3F3E8] px-2.5 py-0.5 text-[#2F6344]">
                Takt {selectedBarIdx + 1} gewählt ({Number(fillQ.toFixed(2))} / {Number(capQ.toFixed(2))} Viertel)
              </span>
              <span className="text-[11px] text-[#8A7B67]">Takt antippen zum Auswählen</span>
            </div>

            <StaffNotation
              snippet={current}
              isEditing={!isPlayingCurrent}
              isPlaying={isPlayingCurrent}
              activeBarNumber={isPlayingCurrent ? playhead.barNumber : 0}
              activeEventId={isPlayingCurrent ? playhead.eventId : null}
              emptyBarBeat={isPlayingCurrent ? playhead.emptyBarBeat : 0}
              emptyBarTotal={isPlayingCurrent ? playhead.emptyBarTotal : 0}
              selectedBarIndex={selectedBarIdx}
              selectedEventIndex={selectedEventIdx}
              onSelectBar={(idx) => {
                setSelectedBarIdx(idx);
                setSelectedEventIdx(null);
              }}
              onSelectEvent={(bIdx, evIdx) => {
                setSelectedBarIdx(bIdx);
                setSelectedEventIdx(evIdx);
              }}
            />
          </div>

          {/* Direkter, einfacher Rhythmus-Baukasten für Schüler:innen */}
          <div className="space-y-3 rounded-2xl border-2 border-[#D7C9AE] bg-[#FAF4E6] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <select
                  value={`${current.time_signature.numerator}/${current.time_signature.denominator}`}
                  onChange={(e) => {
                    const [num, den] = e.target.value.split('/').map(Number);
                    mutateCurrent((s) => ({
                      ...s,
                      time_signature: { numerator: num, denominator: den as 2 | 4 | 8 | 16 },
                    }));
                  }}
                  className="rounded-lg border-2 border-[#D8CBB3] bg-[#FFFDF8] px-2.5 py-1 text-xs font-extrabold text-[#3E352B]"
                >
                  {TIME_SIGS.map((t) => (
                    <option key={t.label} value={t.label}>
                      {t.label}-Takt
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    mutateCurrent((s) => {
                      s.bars.push({
                        bar_number: s.bars.length + 1,
                        status: 'empty_bar',
                        is_anacrusis: false,
                        time_signature_override: null,
                        repeat_start: false,
                        repeat_end: false,
                        repeat_count: 2,
                        validation_message: null,
                        events: [],
                      });
                      return s;
                    });
                    setSelectedBarIdx(current.bars.length);
                    setSelectedEventIdx(null);
                  }}
                  className="school-btn inline-flex items-center gap-1 rounded-lg border border-[#9CC0DC] bg-[#EAF3FA] px-2.5 py-1 text-xs font-bold text-[#2F5F86] hover:bg-[#DCEBF7]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Takt +
                </button>
                <button
                  type="button"
                  onClick={() => {
                    mutateCurrent((s) => {
                      const b = s.bars[selectedBarIdx];
                      if (b) b.events = [];
                      return s;
                    });
                    setSelectedEventIdx(null);
                  }}
                  className="school-btn inline-flex items-center gap-1 rounded-lg border border-[#D8CBB3] bg-[#FFFDF8] px-2.5 py-1 text-xs font-bold text-[#5D5040] hover:bg-[#FFF5DC]"
                >
                  <Eraser className="h-3.5 w-3.5" />
                  Takt leeren
                </button>
                {current.bars.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      mutateCurrent((s) => {
                        s.bars.splice(selectedBarIdx, 1);
                        return s;
                      });
                      setSelectedBarIdx((i) => Math.max(0, i - 1));
                      setSelectedEventIdx(null);
                    }}
                    className="school-btn inline-flex items-center gap-1 rounded-lg border border-[#E8B1A2] bg-[#FFF0EC] px-2 py-1 text-xs font-bold text-[#AD442E] hover:bg-[#FDE2DA]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Takt weg
                  </button>
                )}
                <button
                  type="button"
                  disabled={history.length === 0}
                  onClick={() => {
                    if (history.length === 0) return;
                    const prev = history[history.length - 1];
                    setHistory((h) => h.slice(0, -1));
                    setSnippets((list) => list.map((x) => (x.id === prev.id ? prev : x)));
                  }}
                  className="school-btn inline-flex items-center gap-1 rounded-lg border border-[#D8CBB3] bg-[#FFFDF8] px-2 py-1 text-xs font-bold text-[#5D5040] hover:bg-[#FFF5DC] disabled:opacity-40"
                  title="Rückgängig"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { label: '𝅝 Ganze', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(1)]) },
                { label: '𝅗𝅥 Halbe', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(2)]) },
                { label: '♩ Viertel', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(4)]) },
                { label: '♪ Achtel', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(8)]) },
                { label: '𝅘𝅥𝅯 16tel', cls: 'border-[#9CC0DC] bg-[#EEF6FC] text-[#2B567A]', fn: () => appendEvents([createEvent(16)]) },
                { label: '♫ 2×Achtel', cls: 'border-[#E6C36B] bg-[#FFF6D8] text-[#7D570B]', fn: () => appendEvents([createEvent(8), createEvent(8)]) },
                { label: '♬ 4×16tel', cls: 'border-[#E6C36B] bg-[#FFF6D8] text-[#7D570B]', fn: () => appendEvents([createEvent(16), createEvent(16), createEvent(16), createEvent(16)]) },
                { label: '♪𝅘𝅥𝅯𝅘𝅥𝅯', cls: 'border-[#E6C36B] bg-[#FFF6D8] text-[#7D570B]', fn: () => appendEvents([createEvent(8), createEvent(16), createEvent(16)]) },
                { label: '𝅘𝅥𝅯𝅘𝅥𝅯♪', cls: 'border-[#E6C36B] bg-[#FFF6D8] text-[#7D570B]', fn: () => appendEvents([createEvent(16), createEvent(16), createEvent(8)]) },
                {
                  label: '3×♪ Triole',
                  cls: 'border-[#C5B0DF] bg-[#F4EEFA] text-[#5B3E82]',
                  fn: () =>
                    appendEvents([
                      createEvent(8, { tuplet: { actual: 3, normal: 2 } }),
                      createEvent(8, { tuplet: { actual: 3, normal: 2 } }),
                      createEvent(8, { tuplet: { actual: 3, normal: 2 } }),
                    ]),
                },
                { label: '𝄽 Pause', cls: 'border-[#9FC4AA] bg-[#ECF7EF] text-[#2E6242]', fn: () => appendEvents([createEvent(4, { kind: 'rest' })]) },
                { label: '𝄾 Achtelpause', cls: 'border-[#9FC4AA] bg-[#ECF7EF] text-[#2E6242]', fn: () => appendEvents([createEvent(8, { kind: 'rest' })]) },
                { label: '· Punkt', cls: 'border-[#D8CBB3] bg-[#FFFDF8] text-[#4E4234]', fn: toggleDot },
                { label: '⌫ Weg', cls: 'border-[#E5A797] bg-[#FFF0EC] text-[#AD442E]', fn: removeLastOrSelected },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  onClick={btn.fn}
                  className={`school-btn rounded-xl border-2 px-2.5 py-1.5 text-xs font-extrabold shadow-[0_2px_0_rgba(0,0,0,0.06)] hover:brightness-97 ${btn.cls}`}
                >
                  {btn.label}
                </button>
              ))}
            </div>

            {current.playback_mode === 'piano' && (
              <div className="border-t border-[#E4D8C1] pt-3">
                <div className="mb-2 text-xs font-bold text-[#5D5040]">
                  Klaviatur (Ton: <span className="text-[#36648A]">{midiToPitchName(activePitch)}</span>)
                </div>
                <div className="flex flex-wrap gap-1">
                  {STUDENT_PIANO_KEYS.map((k) => {
                    const active = activePitch === k.midi;
                    return (
                      <button
                        key={k.midi}
                        type="button"
                        onClick={() => handlePianoClick(k.midi)}
                        className={`school-btn rounded-lg border px-1.5 py-2 text-[10px] font-extrabold ${
                          k.isSharp
                            ? active
                              ? 'border-[#36648A] bg-[#5B8FB9] text-white'
                              : 'border-[#3D362E] bg-[#453D34] text-[#FAF5EB] hover:bg-[#5B5146]'
                            : active
                            ? 'border-[#E0A92D] bg-[#FFF0B8] text-[#6B4808]'
                            : 'border-[#D7CBB4] bg-[#FFFDF8] text-[#3B332A] hover:bg-[#F5ECD9]'
                        }`}
                      >
                        {k.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Temporäre gebaute Takte dieser Sitzung */}
        <section className="pt-1">
          <h2 className="mb-2.5 text-sm font-bold text-[#6E604F]">
            Meine gebauten Takte (nur für diese Sitzung · {snippets.length})
          </h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {snippets.map((s) => {
              const isSel = s.id === current.id;
              return (
                <div
                  key={s.id}
                  onClick={() => {
                    audioEngine.stop();
                    setCurrentId(s.id);
                    setHistory([]);
                    setSelectedBarIdx(0);
                    setSelectedEventIdx(null);
                  }}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-2xl border-2 bg-[#FFFDF8] px-3 py-2.5 transition ${
                    isSel
                      ? 'border-[#5E9E75] ring-2 ring-[#C5E5CF]'
                      : 'border-[#E4D8C1] hover:border-[#C5B495]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-extrabold text-[#383027]">{s.title}</div>
                    <div className="text-[10px] font-bold text-[#857764]">
                      {s.time_signature.numerator}/{s.time_signature.denominator} · {s.bars.length} Takte
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteSnippet(s.id);
                    }}
                    className="rounded-lg p-1 text-[#A89A85] hover:bg-[#FDECE8] hover:text-[#B84C35]"
                    title="Löschen"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
};
