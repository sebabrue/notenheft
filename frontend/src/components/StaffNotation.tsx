import React, { useEffect, useRef } from 'react';
import {
  Accidental,
  BarlineType,
  Beam,
  Dot,
  Formatter,
  Renderer,
  Stave,
  StaveNote,
  StaveTie,
  Tuplet,
  Voice,
} from 'vexflow';
import type { Bar, MusicEvent, Snippet } from '../types/music';
import { barCapacityQuarters, barTotalQuarters, midiToPitchName } from '../types/music';

interface StaffNotationProps {
  snippet: Snippet;
  isEditing: boolean;
  isPlaying: boolean;
  activeBarNumber?: number;
  activeEventId?: string | null;
  emptyBarBeat?: number;
  emptyBarTotal?: number;
  selectedBarIndex?: number | null;
  selectedEventIndex?: number | null;
  onSelectBar?: (barIndex: number) => void;
  onSelectEvent?: (barIndex: number, eventIndex: number) => void;
}

function durationToVex(ev: MusicEvent): string {
  const base =
    ev.duration_base === 1
      ? 'w'
      : ev.duration_base === 2
      ? 'h'
      : ev.duration_base === 4
      ? 'q'
      : String(ev.duration_base);
  return `${base}${'d'.repeat(ev.dots)}${ev.kind === 'rest' ? 'r' : ''}`;
}

function pitchNameToVexKey(name: string): { key: string; accidental: string | null } {
  const clean = name.trim().replace('♯', '#').replace('♭', 'b');
  const m = /^([A-Ga-gH])(#|b|bb|##)?(-?\d+)$/.exec(clean);
  if (!m) return { key: 'c/4', accidental: null };
  let letter = m[1].toLowerCase();
  if (letter === 'h') letter = 'b';
  const acc = m[2] || null;
  return { key: `${letter}${acc ?? ''}/${m[3]}`, accidental: acc };
}

function barToVexKeys(
  ev: MusicEvent,
  staffType: Snippet['staff_type']
): { keys: string[]; accidentals: (string | null)[] } {
  if (ev.kind === 'rest') {
    return {
      keys: [staffType === 'bass_5line' ? 'd/3' : 'b/4'],
      accidentals: [null],
    };
  }
  if (staffType === 'rhythm_1line') {
    return { keys: ['b/4'], accidentals: [null] };
  }
  const names =
    ev.pitch_names.length > 0
      ? ev.pitch_names
      : ev.pitches.length > 0
      ? ev.pitches.map(midiToPitchName)
      : [staffType === 'bass_5line' ? 'C3' : 'C4'];

  const pairs = names.map(pitchNameToVexKey);
  return {
    keys: pairs.map((p) => p.key),
    accidentals: pairs.map((p) => p.accidental),
  };
}

function paintNoteDom(node: SVGElement, color: string, emphasize: boolean) {
  const targets = node.querySelectorAll('path, ellipse, circle, rect, line');
  targets.forEach((el) => {
    const tag = el.tagName.toLowerCase();
    const curFill = el.getAttribute('fill');
    if (curFill !== 'none') {
      el.setAttribute('fill', color);
    }
    const curStroke = el.getAttribute('stroke');
    if (curStroke && curStroke !== 'none') {
      el.setAttribute('stroke', color);
    } else if (tag === 'path' || tag === 'line') {
      el.setAttribute('stroke', color);
    }
  });
  node.style.filter = emphasize ? 'drop-shadow(0 0 5px rgba(214, 71, 46, 0.55))' : '';
}

const SingleBarSvg: React.FC<{
  bar: Bar;
  barIndex: number;
  isFirst: boolean;
  isRowStart: boolean;
  staffType: Snippet['staff_type'];
  keySignature: string;
  defaultTimeSig: Snippet['time_signature'];
  isEditing: boolean;
  isAnyPlaying: boolean;
  isPlayingBar: boolean;
  activeEventId: string | null;
  emptyBarBeat: number;
  emptyBarTotal: number;
  isSelectedBar: boolean;
  selectedEventIndex: number | null;
  onSelectBar?: (barIndex: number) => void;
  onSelectEvent?: (barIndex: number, eventIndex: number) => void;
}> = ({
  bar,
  barIndex,
  isFirst,
  isRowStart,
  staffType,
  keySignature,
  defaultTimeSig,
  isEditing,
  isAnyPlaying,
  isPlayingBar,
  activeEventId,
  emptyBarBeat,
  emptyBarTotal,
  isSelectedBar,
  selectedEventIndex,
  onSelectBar,
  onSelectEvent,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const noteNodesRef = useRef<{ id: string; idx: number; node: SVGElement }[]>([]);

  const ts = bar.time_signature_override ?? defaultTimeSig;
  const isEmpty = bar.status === 'empty_bar' || bar.events.length === 0;
  // Exact 1.22 : 1 ratio matching grid-cols-[1.22fr_1fr_1fr_1fr] -> identical scale & staff height across all 4 bars!
  const barWidth = isRowStart ? 268 : 220;
  const height = 98;

  // Effect 1: Draw VexFlow SVG ONLY when musical data changes — NEVER during playback!
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.innerHTML = '';
    noteNodesRef.current = [];

    try {
      const renderer = new Renderer(el, Renderer.Backends.SVG);
      renderer.resize(barWidth, height);
      const svgEl = el.querySelector('svg');
      if (svgEl) {
        svgEl.setAttribute('viewBox', `0 0 ${barWidth} ${height}`);
        svgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        svgEl.style.width = '100%';
        svgEl.style.height = 'auto';
        svgEl.style.display = 'block';
      }
      const ctx = renderer.getContext();

      const stave = new Stave(4, -2, barWidth - 8, {
        num_lines: staffType === 'rhythm_1line' ? 1 : 5,
      });

      const addClefAndKey = (target: Stave) => {
        if (staffType === 'treble_5line') {
          target.addClef('treble');
          if (keySignature && keySignature !== 'C') {
            try {
              target.addKeySignature(keySignature);
            } catch {
              // ignore
            }
          }
        } else if (staffType === 'bass_5line') {
          target.addClef('bass');
          if (keySignature && keySignature !== 'C') {
            try {
              target.addKeySignature(keySignature);
            } catch {
              // ignore
            }
          }
        } else {
          target.addClef('percussion');
        }
      };

      if (isRowStart) {
        addClefAndKey(stave);
        if (isFirst || bar.time_signature_override) {
          stave.addTimeSignature(`${ts.numerator}/${ts.denominator}`);
        } else {
          // Match exact noteStartX of Row 1 (invisible time-signature placeholder) so notes align vertically across rows
          const refStave = new Stave(4, -2, barWidth - 8, {
            num_lines: staffType === 'rhythm_1line' ? 1 : 5,
          });
          addClefAndKey(refStave);
          refStave.addTimeSignature(`${defaultTimeSig.numerator}/${defaultTimeSig.denominator}`);
          stave.setNoteStartX(refStave.getNoteStartX());
        }
      } else if (bar.time_signature_override) {
        stave.addTimeSignature(`${ts.numerator}/${ts.denominator}`);
      }

      if (bar.repeat_start) stave.setBegBarType(BarlineType.REPEAT_BEGIN);
      if (bar.repeat_end) stave.setEndBarType(BarlineType.REPEAT_END);

      stave.setContext(ctx).draw();

      if (isEmpty) {
        const xStart = stave.getNoteStartX() + 8;
        const availW = Math.max(40, barWidth - xStart - 16);
        const yTop = 18;
        const boxH = 48;

        ctx.save();
        ctx.setFillStyle('rgba(91, 143, 185, 0.10)');
        ctx.setStrokeStyle('#5B8FB9');
        ctx.setLineDash([6, 4]);
        ctx.setLineWidth(1.6);
        ctx.beginPath();
        ctx.rect(xStart, yTop, availW, boxH);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.setFillStyle('#356185');
        ctx.setFont('bold 12px Nunito, sans-serif');
        ctx.fillText('Leerer Takt', xStart + 10, yTop + boxH / 2 - 2);
        ctx.setFillStyle('#5B8FB9');
        ctx.setFont('11px Nunito, sans-serif');
        ctx.fillText(isEditing ? 'Hier einfügen' : 'Lückentakt', xStart + 10, yTop + boxH / 2 + 13);
        ctx.restore();
        return;
      }

      const clefName = staffType === 'bass_5line' ? 'bass' : 'treble';
      const vexNotes: StaveNote[] = [];
      const tupletRuns: StaveNote[][] = [];
      let currentTuplet: StaveNote[] = [];

      bar.events.forEach((ev) => {
        const { keys, accidentals } = barToVexKeys(ev, staffType);
        const sn = new StaveNote({
          clef: clefName,
          keys,
          duration: durationToVex(ev),
          auto_stem: staffType !== 'rhythm_1line',
        });

        if (staffType === 'rhythm_1line' && ev.kind === 'note') {
          sn.setStemDirection(1);
        }

        accidentals.forEach((acc, kIdx) => {
          if (acc) sn.addModifier(new Accidental(acc), kIdx);
        });

        for (let d = 0; d < ev.dots; d++) {
          Dot.buildAndAttach([sn], { all: true });
        }

        sn.setStyle({ fillStyle: '#2B251F', strokeStyle: '#2B251F' });
        vexNotes.push(sn);

        if (ev.tuplet) {
          currentTuplet.push(sn);
          if (currentTuplet.length === ev.tuplet.actual) {
            tupletRuns.push(currentTuplet);
            currentTuplet = [];
          }
        } else if (currentTuplet.length > 0) {
          if (currentTuplet.length >= 2) tupletRuns.push(currentTuplet);
          currentTuplet = [];
        }
      });
      if (currentTuplet.length >= 2) tupletRuns.push(currentTuplet);

      const voice = new Voice({ num_beats: ts.numerator, beat_value: ts.denominator });
      voice.setStrict(false);
      voice.addTickables(vexNotes);

      const beams = Beam.generateBeams(vexNotes, {
        beam_rests: false,
        maintain_stem_directions: staffType === 'rhythm_1line',
      });

      const formatWidth = Math.max(70, barWidth - (stave.getNoteStartX() - 4) - 16);
      new Formatter().joinVoices([voice]).format([voice], formatWidth);
      voice.draw(ctx, stave);
      beams.forEach((b) => b.setContext(ctx).draw());

      tupletRuns.forEach((run) => {
        try {
          new Tuplet(run).setContext(ctx).draw();
        } catch {
          // ignore
        }
      });

      bar.events.forEach((ev, idx) => {
        if (ev.tie_to_next && idx + 1 < vexNotes.length && bar.events[idx + 1].kind === 'note') {
          try {
            new StaveTie({
              first_note: vexNotes[idx],
              last_note: vexNotes[idx + 1],
              first_indices: [0],
              last_indices: [0],
            })
              .setContext(ctx)
              .draw();
          } catch {
            // ignore
          }
        }
      });

      const collected: { id: string; idx: number; node: SVGElement }[] = [];
      vexNotes.forEach((sn, evIdx) => {
        const domNode = sn.getSVGElement();
        if (domNode) {
          collected.push({ id: bar.events[evIdx].id, idx: evIdx, node: domNode });
          if (isEditing && onSelectEvent) {
            domNode.style.cursor = 'pointer';
            domNode.addEventListener('click', (e) => {
              e.stopPropagation();
              onSelectEvent(barIndex, evIdx);
            });
          }
        }
      });
      noteNodesRef.current = collected;
    } catch (err) {
      el.innerHTML = `<div class="p-3 text-xs text-[#9E4F3D]">Darstellungshinweis (${String(err)})</div>`;
    }
  }, [bar, barIndex, isFirst, isRowStart, staffType, keySignature, ts, barWidth, isEmpty, isEditing, onSelectEvent]);

  // Effect 2: Instant (<0.2ms) SVG DOM color highlight during playback or edit selection — zero flicker!
  useEffect(() => {
    for (const entry of noteNodesRef.current) {
      const isActiveNote = isPlayingBar && activeEventId === entry.id;
      const isSelectedNote = !isAnyPlaying && isEditing && isSelectedBar && selectedEventIndex === entry.idx;

      if (isActiveNote) {
        paintNoteDom(entry.node, '#D6452E', true);
      } else if (isSelectedNote) {
        paintNoteDom(entry.node, '#D66853', false);
      } else {
        paintNoteDom(entry.node, '#2B251F', false);
      }
    }
  }, [isAnyPlaying, isPlayingBar, activeEventId, isEditing, isSelectedBar, selectedEventIndex, bar]);

  const totalQ = barTotalQuarters(bar);
  const capQ = barCapacityQuarters(ts);

  // Strict color rules:
  // 1) Playing: active bar pops vividly for kids; other bars step back softly!
  // 2) Editing (not playing): selected bar gets clear green edit frame.
  // 3) Normal view (not editing, not playing): NO bar selected/colored — calm & clean!
  let cardStyle = 'border-[#E5DAC4] bg-[#FFFDF8]';
  if (isAnyPlaying) {
    if (isPlayingBar) {
      cardStyle =
        'border-[#2E8555] bg-[#FFF5B8] ring-4 ring-[#68C78B]/70 shadow-[0_8px_22px_-6px_rgba(46,133,85,0.45)] scale-[1.03] z-10';
    } else if (bar.status === 'empty_bar') {
      cardStyle = 'border-[#B6CEE0] bg-[#F4F9FD] opacity-65';
    } else {
      cardStyle = 'border-[#E5DAC4] bg-[#FFFDF8] opacity-65';
    }
  } else if (isEditing) {
    if (isSelectedBar) {
      cardStyle = 'border-[#3F825C] bg-[#EDF8F1] ring-2 ring-[#A9DBBC] shadow-xs';
    } else if (bar.status === 'empty_bar') {
      cardStyle = 'border-[#9CC0DC] bg-[#F4F9FD] hover:border-[#5B8FB9]';
    } else if (bar.status === 'incomplete' || bar.status === 'overflow') {
      cardStyle = 'border-[#E6A28E] bg-[#FFF6F3]';
    } else {
      cardStyle = 'border-[#E5DAC4] bg-[#FFFDF8] hover:border-[#B6C9B0]';
    }
  } else {
    // Clean default classroom view: no selection highlight at all!
    if (bar.status === 'empty_bar') {
      cardStyle = 'border-[#A8C7DF] bg-[#F6FAFD]';
    } else if (bar.status === 'incomplete' || bar.status === 'overflow') {
      cardStyle = 'border-[#E8B2A2] bg-[#FFF8F6]';
    }
  }

  return (
    <div
      onClick={() => {
        if (isEditing && onSelectBar) onSelectBar(barIndex);
      }}
      className={`relative min-w-0 select-none rounded-2xl border-2 transition-all duration-100 ${cardStyle} ${
        isEditing ? 'cursor-pointer' : 'cursor-default'
      }`}
      title={bar.validation_message ?? `Takt ${bar.bar_number}`}
    >
      <div className="flex items-center justify-between px-2.5 pt-1 text-[11px] font-bold">
        {isPlayingBar ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-[#2E8555] px-2.5 py-0.5 text-[11px] font-extrabold text-white shadow-2xs">
            ▶ Takt {bar.bar_number}
          </span>
        ) : (
          <span className="text-[#7A6E5D]">
            Takt {bar.bar_number}
            {bar.is_anacrusis ? ' · Auftakt' : ''}
          </span>
        )}

        {/* Live beat dots inside an empty bar during playback */}
        {isPlayingBar && isEmpty && emptyBarTotal > 0 ? (
          <div className="flex items-center gap-1">
            {Array.from({ length: emptyBarTotal }, (_, i) => {
              const beat = i + 1;
              const lit = beat === emptyBarBeat;
              return (
                <span
                  key={beat}
                  className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-extrabold transition-transform ${
                    lit
                      ? 'scale-115 bg-[#D6452E] text-white'
                      : 'bg-[#E9DFC9] text-[#7A6E5D]'
                  }`}
                >
                  {beat}
                </span>
              );
            })}
          </div>
        ) : (
          <>
            {bar.status === 'empty_bar' && (
              <span className="rounded-full bg-[#DCEBF7] px-2 py-0.5 text-[10px] font-extrabold text-[#36648A]">
                Lückentakt
              </span>
            )}
            {(bar.status === 'incomplete' || bar.status === 'overflow') && (
              <span className="rounded-full bg-[#FDE3DB] px-2 py-0.5 text-[10px] font-extrabold text-[#B54B34]">
                {Number(totalQ.toFixed(2))} / {Number(capQ.toFixed(2))}
              </span>
            )}
          </>
        )}
      </div>
      <div ref={containerRef} className="overflow-hidden" />
    </div>
  );
};

export const StaffNotation: React.FC<StaffNotationProps> = ({
  snippet,
  isEditing,
  isPlaying,
  activeBarNumber = 0,
  activeEventId = null,
  emptyBarBeat = 0,
  emptyBarTotal = 0,
  selectedBarIndex = null,
  selectedEventIndex = null,
  onSelectBar,
  onSelectEvent,
}) => {
  return (
    <div className="grid grid-cols-1 gap-2.5 min-[460px]:grid-cols-2 min-[680px]:grid-cols-[1.22fr_1fr_1fr_1fr]">
      {snippet.bars.map((bar, idx) => (
        <SingleBarSvg
          key={`${snippet.id}-bar-${idx}`}
          bar={bar}
          barIndex={idx}
          isFirst={idx === 0}
          isRowStart={idx % 4 === 0}
          staffType={snippet.staff_type}
          keySignature={snippet.key_signature}
          defaultTimeSig={snippet.time_signature}
          isEditing={isEditing}
          isAnyPlaying={isPlaying}
          isPlayingBar={isPlaying && activeBarNumber === bar.bar_number}
          activeEventId={isPlaying ? activeEventId : null}
          emptyBarBeat={isPlaying && activeBarNumber === bar.bar_number ? emptyBarBeat : 0}
          emptyBarTotal={isPlaying && activeBarNumber === bar.bar_number ? emptyBarTotal : 0}
          isSelectedBar={isEditing && selectedBarIndex === idx}
          selectedEventIndex={isEditing && selectedBarIndex === idx ? selectedEventIndex : null}
          onSelectBar={onSelectBar}
          onSelectEvent={onSelectEvent}
        />
      ))}
    </div>
  );
};
