from dataclasses import dataclass
from fractions import Fraction
import hashlib
import json

from app.schemas import Bar, EmptyBarBehavior, MusicEvent, PlaybackMode, TimeSignature


NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
NOTE_MAP = {
    "C": 0, "C#": 1, "DB": 1, "D": 2, "D#": 3, "EB": 3,
    "E": 4, "FB": 4, "E#": 5, "F": 5, "F#": 6, "GB": 6,
    "G": 7, "G#": 8, "AB": 8, "A": 9, "A#": 10, "BB": 10,
    "H": 11, "B": 11, "CB": 11, "B#": 0,
}


def midi_to_pitch_name(midi: int) -> str:
    octave = (midi // 12) - 1
    name = NOTE_NAMES_SHARP[midi % 12]
    return f"{name}{octave}"


def pitch_name_to_midi(name: str) -> int | None:
    s = name.strip().upper().replace("♯", "#").replace("♭", "B")
    if len(s) < 2:
        return None
    # Handle octave at end (e.g. C#4, Bb3, F4)
    i = len(s) - 1
    while i >= 0 and (s[i].isdigit() or s[i] == "-"):
        i -= 1
    note_part = s[: i + 1]
    oct_part = s[i + 1 :]
    if note_part not in NOTE_MAP or not oct_part:
        return None
    try:
        octave = int(oct_part)
    except ValueError:
        return None
    midi = (octave + 1) * 12 + NOTE_MAP[note_part]
    if 21 <= midi <= 108:
        return midi
    return None


def event_duration_quarters(ev: MusicEvent) -> Fraction:
    """Exact duration in quarter-note beats using rational arithmetic."""
    base = Fraction(4, ev.duration_base)  # quarter=1, eighth=1/2, half=2, whole=4
    if ev.dots == 1:
        base *= Fraction(3, 2)
    elif ev.dots == 2:
        base *= Fraction(7, 4)
    if ev.tuplet is not None:
        base *= Fraction(ev.tuplet.normal, ev.tuplet.actual)
    return base


def bar_capacity_quarters(ts: TimeSignature) -> Fraction:
    """Exact bar capacity in quarter-note beats."""
    return Fraction(ts.numerator * 4, ts.denominator)


def format_fraction(val: Fraction) -> str:
    if val.denominator == 1:
        return str(val.numerator)
    return f"{float(val):.3g}"


def validate_bars(
    bars: list[Bar],
    default_time_signature: TimeSignature,
    playback_mode: PlaybackMode,
) -> tuple[list[Bar], list[str]]:
    """
    Validates every bar deterministically using exact Fraction math.
    - Empty bars are preserved explicitly as status='empty_bar' (never dropped or errored).
    - Pitch names & MIDI numbers are normalized.
    - Incomplete / overflow bars are flagged with clear German diagnostics while remaining playable.
    """
    if not bars:
        bars = [Bar(bar_number=1, status="empty_bar", events=[])]

    validated: list[Bar] = []
    warnings: list[str] = []

    for idx, bar in enumerate(bars, start=1):
        ts = bar.time_signature_override or default_time_signature
        expected = bar_capacity_quarters(ts)

        norm_events: list[MusicEvent] = []
        total = Fraction(0, 1)

        for ev in bar.events:
            ev_copy = ev.model_copy(deep=True)
            if ev_copy.kind == "rest":
                ev_copy.pitches = []
                ev_copy.pitch_names = []
                ev_copy.tie_to_next = False
            else:
                # Normalize pitches / pitch_names
                if not ev_copy.pitches and ev_copy.pitch_names:
                    parsed = [pitch_name_to_midi(n) for n in ev_copy.pitch_names]
                    ev_copy.pitches = [m for m in parsed if m is not None]
                if ev_copy.pitches and len(ev_copy.pitch_names) != len(ev_copy.pitches):
                    ev_copy.pitch_names = [midi_to_pitch_name(m) for m in ev_copy.pitches]
                if playback_mode == "piano" and not ev_copy.pitches:
                    # Default to C4 so piano playback always sounds a valid pitch
                    ev_copy.pitches = [60]
                    ev_copy.pitch_names = ["C4"]

            total += event_duration_quarters(ev_copy)
            norm_events.append(ev_copy)

        b_copy = bar.model_copy(deep=True)
        b_copy.bar_number = idx
        b_copy.events = norm_events

        if len(norm_events) == 0:
            b_copy.status = "empty_bar"
            b_copy.validation_message = f"Leerer Takt ({ts.numerator}/{ts.denominator}) – bereit zum Ausfüllen"
        elif total == expected:
            b_copy.status = "playable"
            b_copy.validation_message = None
        elif total < expected:
            if b_copy.is_anacrusis:
                b_copy.status = "playable"
                b_copy.validation_message = f"Auftakt ({format_fraction(total)} / {format_fraction(expected)} Viertel)"
            else:
                diff = expected - total
                b_copy.status = "incomplete"
                msg = (
                    f"Takt {idx}: {format_fraction(total)} statt {format_fraction(expected)} Viertel "
                    f"(es fehlen {format_fraction(diff)} Viertel)"
                )
                b_copy.validation_message = msg
                warnings.append(msg)
        else:
            diff = total - expected
            b_copy.status = "overflow"
            msg = (
                f"Takt {idx}: {format_fraction(total)} statt {format_fraction(expected)} Viertel "
                f"({format_fraction(diff)} Viertel zu viel)"
            )
            b_copy.validation_message = msg
            warnings.append(msg)

        validated.append(b_copy)

    return validated, warnings


def compute_render_hash(
    bars: list[Bar],
    time_signature: TimeSignature,
    bpm: int,
    playback_mode: PlaybackMode,
    count_in_bars: int,
    empty_bar_behavior: EmptyBarBehavior,
) -> str:
    """Deterministic SHA-256 hash over all playback-relevant fields."""
    payload = {
        "v": 3,
        "time_signature": time_signature.model_dump(),
        "bpm": bpm,
        "playback_mode": playback_mode,
        "count_in_bars": count_in_bars,
        "empty_bar_behavior": empty_bar_behavior,
        "bars": [
            {
                "bar_number": b.bar_number,
                "status": b.status,
                "is_anacrusis": b.is_anacrusis,
                "time_signature_override": (
                    b.time_signature_override.model_dump() if b.time_signature_override else None
                ),
                "repeat_start": b.repeat_start,
                "repeat_end": b.repeat_end,
                "repeat_count": b.repeat_count,
                "events": [
                    {
                        "kind": e.kind,
                        "duration_base": e.duration_base,
                        "dots": e.dots,
                        "tuplet": e.tuplet.model_dump() if e.tuplet else None,
                        "pitches": e.pitches,
                        "tie_to_next": e.tie_to_next,
                        "accent": e.accent,
                    }
                    for e in b.events
                ],
            }
            for b in bars
        ],
    }
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def expand_bar_repeats(bars: list[Bar]) -> list[Bar]:
    """Expands simple repeat_start / repeat_end sections deterministically."""
    if not bars:
        return []
    expanded: list[Bar] = []
    section_start = 0
    i = 0
    # Prevent accidental huge expansion
    max_bars = 256
    while i < len(bars) and len(expanded) < max_bars:
        bar = bars[i]
        if bar.repeat_start:
            section_start = i
        expanded.append(bar)
        if bar.repeat_end:
            extra_repeats = max(1, bar.repeat_count - 1)
            segment = bars[section_start : i + 1]
            for _ in range(extra_repeats):
                for seg_bar in segment:
                    if len(expanded) < max_bars:
                        expanded.append(seg_bar)
            section_start = i + 1
        i += 1
    return expanded


@dataclass
class ScheduledSound:
    time_sec: float
    duration_sec: float
    sound_type: str  # "click_high" | "click_low" | "clap" | "piano"
    midi: int | None = None
    velocity: float = 0.85
    bar_number: int = 0
    event_id: str | None = None


def build_playback_timeline(
    bars: list[Bar],
    default_time_signature: TimeSignature,
    bpm: int,
    playback_mode: PlaybackMode,
    count_in_bars: int,
    empty_bar_behavior: EmptyBarBehavior,
) -> tuple[list[ScheduledSound], float]:
    """
    Shared deterministic timeline builder used by server WAV/MP3 renderer.
    Mirrors the frontend Web Audio scheduler exactly.
    Returns (events, total_duration_sec).
    """
    sec_per_quarter = 60.0 / float(bpm)
    sounds: list[ScheduledSound] = []
    cursor_quarters = Fraction(0, 1)

    # 1. Optional Count-in
    if count_in_bars > 0:
        beat_step = Fraction(4, default_time_signature.denominator)
        # In compound meters like 6/8, click per eighth or dotted quarter; standard beat = 4/den
        for _ in range(count_in_bars):
            for beat_idx in range(default_time_signature.numerator):
                t = float(cursor_quarters) * sec_per_quarter
                sounds.append(
                    ScheduledSound(
                        time_sec=t,
                        duration_sec=0.12,
                        sound_type="click_high" if beat_idx == 0 else "click_low",
                        velocity=0.85 if beat_idx == 0 else 0.6,
                        bar_number=0,
                    )
                )
                cursor_quarters += beat_step

    # 2. Expand repeats and schedule bars
    expanded_bars = expand_bar_repeats(bars)

    # Track active tied notes (midi -> ScheduledSound) across events/bars
    active_ties: dict[int, ScheduledSound] = {}

    for bar in expanded_bars:
        ts = bar.time_signature_override or default_time_signature
        cap = bar_capacity_quarters(ts)

        if bar.status == "empty_bar" or len(bar.events) == 0:
            active_ties.clear()
            beat_step = Fraction(4, ts.denominator)
            if empty_bar_behavior == "metronome_click":
                for beat_idx in range(ts.numerator):
                    t = float(cursor_quarters + beat_step * beat_idx) * sec_per_quarter
                    sounds.append(
                        ScheduledSound(
                            time_sec=t,
                            duration_sec=0.12,
                            sound_type="click_high" if beat_idx == 0 else "click_low",
                            velocity=0.55 if beat_idx == 0 else 0.38,
                            bar_number=bar.bar_number,
                        )
                    )
            cursor_quarters += cap
            continue

        bar_start_q = cursor_quarters
        bar_elapsed = Fraction(0, 1)

        for ev_idx, ev in enumerate(bar.events):
            dur_q = event_duration_quarters(ev)
            t = float(cursor_quarters) * sec_per_quarter
            dur_sec = float(dur_q) * sec_per_quarter

            if ev.kind == "rest":
                active_ties.clear()
            else:
                is_downbeat = bar_elapsed == 0
                vel = 0.95 if (ev.accent or is_downbeat) else 0.80

                if playback_mode == "clap":
                    # Tied clap extends silence after initial clap (no re-attack)
                    if -1 in active_ties:
                        active_ties[-1].duration_sec += dur_sec
                        if not ev.tie_to_next:
                            active_ties.pop(-1, None)
                    else:
                        snd = ScheduledSound(
                            time_sec=t,
                            duration_sec=max(0.15, dur_sec),
                            sound_type="clap",
                            velocity=vel,
                            bar_number=bar.bar_number,
                            event_id=ev.id,
                        )
                        sounds.append(snd)
                        if ev.tie_to_next:
                            active_ties[-1] = snd
                else:
                    pitches = ev.pitches or [60]
                    next_ties: dict[int, ScheduledSound] = {}
                    for midi in pitches:
                        if midi in active_ties:
                            active_ties[midi].duration_sec += dur_sec
                            if ev.tie_to_next:
                                next_ties[midi] = active_ties[midi]
                        else:
                            snd = ScheduledSound(
                                time_sec=t,
                                duration_sec=max(0.08, dur_sec),
                                sound_type="piano",
                                midi=midi,
                                velocity=vel,
                                bar_number=bar.bar_number,
                                event_id=ev.id,
                            )
                            sounds.append(snd)
                            if ev.tie_to_next:
                                next_ties[midi] = snd
                    active_ties = next_ties

            cursor_quarters += dur_q
            bar_elapsed += dur_q

        # If an incomplete bar (non-anacrusis) is shorter than capacity, keep musical grid aligned
        if not bar.is_anacrusis and bar_elapsed < cap:
            cursor_quarters = bar_start_q + cap

    total_sec = float(cursor_quarters) * sec_per_quarter + 0.45  # release tail
    return sounds, total_sec
