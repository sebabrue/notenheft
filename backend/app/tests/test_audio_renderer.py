from pathlib import Path
import soundfile as sf

from app.core.audio_renderer import render_audio_buffer, render_to_cached_file
from app.core.music_validator import compute_render_hash, validate_bars
from app.schemas import Bar, MusicEvent, TimeSignature


def test_render_clap_and_piano_harmonic_interval(tmp_path, monkeypatch):
    monkeypatch.setattr("app.config.settings.data_dir", tmp_path)
    ts = TimeSignature(numerator=4, denominator=4)

    # Rhythm with empty bar in the middle
    clap_bars, _ = validate_bars(
        [
            Bar(bar_number=1, events=[MusicEvent(kind="note", duration_base=4) for _ in range(4)]),
            Bar(bar_number=2, events=[]),
        ],
        ts,
        "clap",
    )
    buf, sr = render_audio_buffer(clap_bars, ts, 120, "clap", 1, "metronome_click")
    assert sr == 44100
    # 1 count-in bar (2s) + 2 bars (4s) + 0.45s tail = 6.45s
    assert abs(len(buf) / sr - 6.45) < 0.05
    assert float(abs(buf).max()) <= 0.96
    assert float(abs(buf).max()) > 0.1

    # Piano harmonic interval (C4 + G4) + melodic note (E4)
    piano_bars, _ = validate_bars(
        [
            Bar(
                bar_number=1,
                events=[
                    MusicEvent(kind="note", duration_base=2, pitches=[60, 67]),
                    MusicEvent(kind="note", duration_base=2, pitches=[64]),
                ],
            )
        ],
        ts,
        "piano",
    )
    rhash = compute_render_hash(piano_bars, ts, 90, "piano", 0, "silent_beats")
    wav_path = render_to_cached_file(rhash, "wav", piano_bars, ts, 90, "piano", 0, "silent_beats")
    assert wav_path.exists()
    data, file_sr = sf.read(wav_path)
    assert file_sr == 44100
    assert len(data) > 44100

    mp3_path = render_to_cached_file(rhash, "mp3", piano_bars, ts, 90, "piano", 0, "silent_beats")
    assert mp3_path.exists()
    assert mp3_path.stat().st_size > 1000
