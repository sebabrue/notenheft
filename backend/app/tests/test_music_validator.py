from app.core.music_validator import (
    build_playback_timeline,
    compute_render_hash,
    validate_bars,
)
from app.schemas import Bar, MusicEvent, TimeSignature, TupletSpec


def test_empty_bar_is_preserved_and_never_errored():
    ts = TimeSignature(numerator=4, denominator=4)
    bars = [
        Bar(bar_number=1, events=[]),
        Bar(
            bar_number=2,
            events=[
                MusicEvent(kind="note", duration_base=4),
                MusicEvent(kind="note", duration_base=4),
                MusicEvent(kind="note", duration_base=2),
            ],
        ),
        Bar(bar_number=3, events=[]),
    ]
    validated, warnings = validate_bars(bars, ts, "clap")
    assert len(validated) == 3
    assert validated[0].status == "empty_bar"
    assert validated[1].status == "playable"
    assert validated[2].status == "empty_bar"
    assert warnings == []


def test_triplets_and_dotted_notes_exact_fraction_math():
    ts = TimeSignature(numerator=3, denominator=4)
    bars = [
        Bar(
            bar_number=1,
            events=[
                # 1 dotted quarter + 1 eighth = 2 quarters
                MusicEvent(kind="note", duration_base=4, dots=1),
                MusicEvent(kind="note", duration_base=8),
                # 3 eighth triplets = 1 quarter -> total 3 quarters!
                MusicEvent(kind="note", duration_base=8, tuplet=TupletSpec(actual=3, normal=2)),
                MusicEvent(kind="note", duration_base=8, tuplet=TupletSpec(actual=3, normal=2)),
                MusicEvent(kind="note", duration_base=8, tuplet=TupletSpec(actual=3, normal=2)),
            ],
        )
    ]
    validated, warnings = validate_bars(bars, ts, "clap")
    assert validated[0].status == "playable"
    assert warnings == []


def test_incomplete_and_overflow_diagnostics():
    ts = TimeSignature(numerator=4, denominator=4)
    bars = [
        Bar(bar_number=1, events=[MusicEvent(kind="note", duration_base=4), MusicEvent(kind="note", duration_base=4)]),
        Bar(bar_number=2, events=[MusicEvent(kind="note", duration_base=1), MusicEvent(kind="note", duration_base=4)]),
        Bar(bar_number=3, is_anacrusis=True, events=[MusicEvent(kind="note", duration_base=4)]),
    ]
    validated, warnings = validate_bars(bars, ts, "clap")
    assert validated[0].status == "incomplete"
    assert validated[1].status == "overflow"
    assert validated[2].status == "playable"  # anacrusis allowed
    assert len(warnings) == 2


def test_render_hash_is_deterministic_and_sensitive():
    ts = TimeSignature(numerator=4, denominator=4)
    b1 = [Bar(bar_number=1, status="playable", events=[MusicEvent(kind="note", duration_base=1)])]
    h1 = compute_render_hash(b1, ts, 90, "clap", 1, "metronome_click")
    h2 = compute_render_hash(b1, ts, 90, "clap", 1, "metronome_click")
    h3 = compute_render_hash(b1, ts, 100, "clap", 1, "metronome_click")
    h4 = compute_render_hash(b1, ts, 90, "piano", 1, "metronome_click")
    assert h1 == h2
    assert h1 != h3
    assert h1 != h4


def test_repeats_and_empty_bar_timeline():
    ts = TimeSignature(numerator=2, denominator=4)
    bars = [
        Bar(bar_number=1, status="empty_bar", repeat_start=True, events=[]),
        Bar(
            bar_number=2,
            status="playable",
            repeat_end=True,
            repeat_count=2,
            events=[MusicEvent(kind="note", duration_base=4), MusicEvent(kind="note", duration_base=4)],
        ),
    ]
    # 120 BPM => 0.5s/quarter; count_in=1 bar (1.0s) + 4 bars expanded (4.0s) + 0.45s tail = 5.45s
    sounds, total_sec = build_playback_timeline(bars, ts, 120, "clap", 1, "metronome_click")
    assert abs(total_sec - 5.45) < 0.01
    claps = [s for s in sounds if s.sound_type == "clap"]
    assert len(claps) == 4  # 2 claps x 2 repeats
