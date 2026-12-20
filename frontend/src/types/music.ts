export type DurationBase = 1 | 2 | 4 | 8 | 16 | 32;
export type PlaybackMode = 'clap' | 'piano';
export type StaffType = 'rhythm_1line' | 'treble_5line' | 'bass_5line';
export type BarStatus = 'playable' | 'empty_bar' | 'incomplete' | 'overflow';
export type EmptyBarBehavior = 'metronome_click' | 'silent_beats';
export type FolderColor = 'green' | 'yellow' | 'coral' | 'blue' | 'lavender';

export interface User {
  id: string;
  username: string;
  display_name: string;
  created_at: string;
}

export interface AuthMe {
  user: User | null;
  registration_code_required: boolean;
}

export interface Folder {
  id: string;
  name: string;
  color: FolderColor;
  created_at: string;
}

export interface TimeSignature {
  numerator: number;
  denominator: 2 | 4 | 8 | 16;
}

export interface TupletSpec {
  actual: number;
  normal: number;
}

export interface MusicEvent {
  id: string;
  kind: 'note' | 'rest';
  duration_base: DurationBase;
  dots: number;
  tuplet: TupletSpec | null;
  pitches: number[];
  pitch_names: string[];
  tie_to_next: boolean;
  accent: boolean;
  lyric: string | null;
}

export interface Bar {
  bar_number: number;
  status: BarStatus;
  is_anacrusis: boolean;
  time_signature_override: TimeSignature | null;
  repeat_start: boolean;
  repeat_end: boolean;
  repeat_count: number;
  validation_message: string | null;
  events: MusicEvent[];
}

export interface Snippet {
  id: string;
  folder_id: string | null;
  title: string;
  image_url: string | null;
  playback_mode: PlaybackMode;
  staff_type: StaffType;
  key_signature: string;
  time_signature: TimeSignature;
  bpm: number;
  count_in_bars: number;
  empty_bar_behavior: EmptyBarBehavior;
  warnings: string[];
  render_hash: string;
  bars: Bar[];
  created_at: string;
  updated_at: string;
}

export interface SystemConfig {
  groq_configured: boolean;
  groq_model: string;
  registration_code_required: boolean;
  max_upload_mb: number;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToPitchName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[midi % 12]}${octave}`;
}

export function eventDurationQuarters(ev: MusicEvent): number {
  let d = 4 / ev.duration_base;
  if (ev.dots === 1) d *= 1.5;
  if (ev.dots === 2) d *= 1.75;
  if (ev.tuplet) d *= ev.tuplet.normal / ev.tuplet.actual;
  return d;
}

export function barCapacityQuarters(ts: TimeSignature): number {
  return (ts.numerator * 4) / ts.denominator;
}

export function barTotalQuarters(bar: Bar): number {
  return bar.events.reduce((acc, ev) => acc + eventDurationQuarters(ev), 0);
}

export function makeEventId(): string {
  return Math.random().toString(36).slice(2, 10);
}
