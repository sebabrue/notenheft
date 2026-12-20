from functools import lru_cache
from pathlib import Path
import shutil
import subprocess

import numpy as np
import soundfile as sf

from app.config import settings
from app.core.generate_samples import PIANO_ANCHOR_MIDIS, SAMPLE_RATE, generate_all_samples
from app.core.music_validator import build_playback_timeline
from app.schemas import Bar, EmptyBarBehavior, PlaybackMode, TimeSignature


def _ensure_samples() -> Path:
    sdir = settings.samples_dir
    if not (sdir / "clap.wav").exists() or not (sdir / f"piano_{PIANO_ANCHOR_MIDIS[0]}.wav").exists():
        generate_all_samples(sdir)
    return sdir


@lru_cache(maxsize=64)
def _load_sample(name: str) -> np.ndarray:
    sdir = _ensure_samples()
    data, _sr = sf.read(sdir / f"{name}.wav", dtype="float32")
    if data.ndim > 1:
        data = data.mean(axis=1)
    return data


def _nearest_piano_anchor(midi: int) -> tuple[int, np.ndarray]:
    anchor = min(PIANO_ANCHOR_MIDIS, key=lambda a: abs(a - midi))
    return anchor, _load_sample(f"piano_{anchor}")


def _pitch_shift_resample(sample: np.ndarray, semitone_delta: int) -> np.ndarray:
    if semitone_delta == 0:
        return sample
    ratio = 2.0 ** (semitone_delta / 12.0)
    new_len = max(1, int(len(sample) / ratio))
    x_old = np.linspace(0.0, len(sample) - 1, len(sample), dtype=np.float64)
    x_new = np.linspace(0.0, len(sample) - 1, new_len, dtype=np.float64)
    return np.interp(x_new, x_old, sample).astype(np.float32)


def _apply_note_envelope(sample: np.ndarray, hold_sec: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Applies natural piano key release after note duration."""
    release_sec = 0.14
    total_samples = int((hold_sec + release_sec) * sr)
    if total_samples >= len(sample):
        return sample.copy()
    out = sample[:total_samples].copy()
    rel_samples = max(1, int(release_sec * sr))
    start_rel = max(0, total_samples - rel_samples)
    fade = np.linspace(1.0, 0.0, total_samples - start_rel, dtype=np.float32) ** 1.5
    out[start_rel:] *= fade
    return out


def render_audio_buffer(
    bars: list[Bar],
    time_signature: TimeSignature,
    bpm: int,
    playback_mode: PlaybackMode,
    count_in_bars: int,
    empty_bar_behavior: EmptyBarBehavior,
) -> tuple[np.ndarray, int]:
    """Deterministically renders the structured music model into a float32 mono buffer."""
    events, total_sec = build_playback_timeline(
        bars=bars,
        default_time_signature=time_signature,
        bpm=bpm,
        playback_mode=playback_mode,
        count_in_bars=count_in_bars,
        empty_bar_behavior=empty_bar_behavior,
    )

    n_samples = max(SAMPLE_RATE // 2, int(np.ceil(total_sec * SAMPLE_RATE)))
    mix = np.zeros(n_samples, dtype=np.float64)

    for ev in events:
        start_idx = max(0, int(round(ev.time_sec * SAMPLE_RATE)))
        if start_idx >= n_samples:
            continue

        if ev.sound_type in ("clap", "click_high", "click_low"):
            buf = _load_sample(ev.sound_type)
        elif ev.sound_type == "piano":
            midi = ev.midi if ev.midi is not None else 60
            anchor, raw = _nearest_piano_anchor(midi)
            shifted = _pitch_shift_resample(raw, midi - anchor)
            buf = _apply_note_envelope(shifted, ev.duration_sec, SAMPLE_RATE)
        else:
            continue

        end_idx = min(n_samples, start_idx + len(buf))
        mix[start_idx:end_idx] += buf[: end_idx - start_idx] * ev.velocity

    # Soft peak limiter (no digital clipping, preserves dynamics)
    peak = float(np.max(np.abs(mix)))
    if peak > 0.94:
        mix = np.tanh(mix / peak * 1.15) * 0.92
    elif peak > 0.001:
        mix = mix * min(1.0, 0.92 / peak)

    return mix.astype(np.float32), SAMPLE_RATE


def render_to_cached_file(
    render_hash: str,
    fmt: str,
    bars: list[Bar],
    time_signature: TimeSignature,
    bpm: int,
    playback_mode: PlaybackMode,
    count_in_bars: int,
    empty_bar_behavior: EmptyBarBehavior,
) -> Path:
    """
    Renders deterministically to WAV or MP3 using render_hash as cache key.
    Re-renders automatically whenever render_hash changes.
    """
    settings.ensure_dirs()
    fmt = fmt.lower()
    if fmt not in ("wav", "mp3"):
        raise ValueError("Unterstützte Audio-Formate: wav, mp3")

    wav_path = settings.audio_cache_dir / f"{render_hash}.wav"
    target_path = settings.audio_cache_dir / f"{render_hash}.{fmt}"

    if target_path.exists() and target_path.stat().st_size > 0:
        return target_path

    if not wav_path.exists() or wav_path.stat().st_size == 0:
        audio, sr = render_audio_buffer(
            bars=bars,
            time_signature=time_signature,
            bpm=bpm,
            playback_mode=playback_mode,
            count_in_bars=count_in_bars,
            empty_bar_behavior=empty_bar_behavior,
        )
        tmp_wav = wav_path.with_suffix(".tmp.wav")
        sf.write(tmp_wav, audio, sr, subtype="PCM_16")
        tmp_wav.replace(wav_path)

    if fmt == "wav":
        return wav_path

    # Convert cached WAV to MP3 (prefer fast in-process lameenc, fallback to ffmpeg)
    tmp_mp3 = target_path.with_suffix(".tmp.mp3")
    try:
        import lameenc

        pcm_f, file_sr = sf.read(wav_path, dtype="float32")
        if pcm_f.ndim > 1:
            pcm_f = pcm_f.mean(axis=1)
        pcm_i16 = np.clip(pcm_f * 32767.0, -32768, 32767).astype(np.int16)

        encoder = lameenc.Encoder()
        encoder.set_bit_rate(192)
        encoder.set_in_sample_rate(file_sr)
        encoder.set_channels(1)
        encoder.set_quality(2)
        mp3_bytes = encoder.encode(pcm_i16.tobytes()) + encoder.flush()
        tmp_mp3.write_bytes(mp3_bytes)
        tmp_mp3.replace(target_path)
        return target_path
    except ImportError:
        pass

    if not shutil.which("ffmpeg"):
        raise RuntimeError("Weder lameenc noch ffmpeg sind für MP3-Export installiert")
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i", str(wav_path),
            "-codec:a", "libmp3lame",
            "-b:a", "192k",
            str(tmp_mp3),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    tmp_mp3.replace(target_path)
    return target_path
