"""
Generates local, self-hosted audio samples used identically by both
the Browser Web Audio API player and the Python server WAV/MP3 renderer.

- clap.wav: Realistic layered studio handclap (micro-bursts + warm body resonance)
- click_high.wav / click_low.wav: Crisp acoustic woodblock metronome ticks
- piano_{midi}.wav (every 3 semitones from MIDI 36 C2 to 96 C7):
  Rendered via FluidSynth + TimGM6mb SoundFont when available (Docker build),
  with a clean acoustic multi-harmonic fallback for local dev without FluidSynth.
"""

import argparse
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile

import numpy as np
from scipy.signal import butter, lfilter
import soundfile as sf

SAMPLE_RATE = 44100
PIANO_ANCHOR_MIDIS = list(range(36, 97, 3))  # 21 anchors: C2..C7 every minor 3rd

SOUNDFONT_CANDIDATES = [
    Path("/usr/share/sounds/sf2/TimGM6mb.sf2"),
    Path("/usr/share/sounds/sf2/FluidR3_GM.sf2"),
    Path("/usr/share/soundfonts/default.sf2"),
]


def _bandpass(sig: np.ndarray, low_hz: float, high_hz: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    b, a = butter(2, [low_hz / (sr / 2), high_hz / (sr / 2)], btype="band")
    return lfilter(b, a, sig)


def _lowpass(sig: np.ndarray, cutoff_hz: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    b, a = butter(2, cutoff_hz / (sr / 2), btype="low")
    return lfilter(b, a, sig)


def generate_clap(sr: int = SAMPLE_RATE) -> np.ndarray:
    """
    Natural single human acoustic handclap (cupped palms in a bright classroom):
    - Warm palm-cavity air pop (~320-420 Hz damped resonance)
    - Crisp single palm+finger skin slap (tight 2.2 ms finger follow-through, no 808 chatter)
    - Natural formant shaping (body ~1.05 kHz, skin presence ~2.4 kHz, smooth roll-off > 5.5 kHz)
    - Subtle short classroom early reflections (clean 130 ms decay)
    """
    rng = np.random.default_rng(108)
    dur = 0.22
    n = int(sr * dur)
    t = np.arange(n, dtype=np.float64) / sr

    # 1. Cupped-palm air cavity "pop" (gives real human handclap warmth/body)
    # Slight downward pitch drop as palms compress and seal
    inst_freq = 310.0 + 135.0 * np.exp(-t / 0.004)
    phase = 2.0 * np.pi * np.cumsum(inst_freq) / sr
    palm_pop = np.sin(phase) * np.exp(-t / 0.0095)
    # Smooth 0.4ms rise to avoid digital click
    atk_pop = max(1, int(0.0004 * sr))
    palm_pop[:atk_pop] *= np.linspace(0.0, 1.0, atk_pop)

    # 2. Primary palm-on-palm slap + natural 2.4 ms finger-tip follow-through
    slap_raw = np.zeros(n, dtype=np.float64)
    impulses = [
        (0.0, 1.00, 0.0055),    # main palm contact
        (2.4, 0.62, 0.0075),    # fingers meeting palm right after
        (5.2, 0.20, 0.0090),    # soft skin release
    ]
    for off_ms, gain, tau in impulses:
        start = int(off_ms * sr / 1000.0)
        rem = n - start
        if rem <= 0:
            continue
        ti = np.arange(rem, dtype=np.float64) / sr
        burst = rng.standard_normal(rem) * np.exp(-ti / tau)
        # Soft 0.35ms attack
        atk = max(1, int(0.00035 * sr))
        if rem > atk:
            burst[:atk] *= np.linspace(0.0, 1.0, atk)
        slap_raw[start:] += gain * burst

    # Shape slap with natural hand-clap formants (no harsh electronic hiss)
    mid_body = _bandpass(slap_raw, 650.0, 1650.0, sr)
    skin_snap = _bandpass(slap_raw, 1700.0, 4400.0, sr)
    air_top = _bandpass(slap_raw, 4200.0, 6800.0, sr)
    dry_clap = 0.55 * palm_pop + 0.85 * mid_body + 0.58 * skin_snap + 0.14 * air_top

    # 3. Gentle, realistic classroom room reflections (short, warm, non-hissy)
    room = np.zeros(n, dtype=np.float64)
    reflections = [
        (13.5, 0.14),
        (21.0, 0.095),
        (31.5, 0.065),
        (44.0, 0.040),
        (61.0, 0.022),
    ]
    for delay_ms, gain in reflections:
        d_samp = int(delay_ms * sr / 1000.0)
        if d_samp < n:
            room[d_samp:] += gain * dry_clap[: n - d_samp]
    # Add tiny diffused room tail
    tail_noise = _lowpass(rng.standard_normal(n), 2100.0, sr) * np.exp(-t / 0.032) * (1.0 - np.exp(-t / 0.010))
    room = _lowpass(room, 2800.0, sr) + 0.028 * tail_noise

    mixed = dry_clap + room

    # Clean fade-out on last 25ms
    fade_n = int(0.025 * sr)
    mixed[-fade_n:] *= np.linspace(1.0, 0.0, fade_n)

    peak = float(np.max(np.abs(mixed)) + 1e-9)
    mixed = (mixed / peak) * 0.90
    return mixed.astype(np.float32)


def generate_woodblock(freq_hz: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    dur = 0.09
    n = int(sr * dur)
    t = np.arange(n) / sr
    rng = np.random.default_rng(int(freq_hz))

    # Woody resonant partials + short mallet click
    body = (
        1.0 * np.sin(2 * np.pi * freq_hz * t) * np.exp(-t / 0.014)
        + 0.45 * np.sin(2 * np.pi * freq_hz * 1.48 * t) * np.exp(-t / 0.009)
        + 0.22 * np.sin(2 * np.pi * freq_hz * 2.76 * t) * np.exp(-t / 0.005)
    )
    mallet = _bandpass(rng.standard_normal(n) * np.exp(-t / 0.002), 1800, 6000, sr)
    sig = body + 0.25 * mallet
    sig /= np.max(np.abs(sig)) + 1e-9
    return (sig * 0.88).astype(np.float32)


def _write_single_note_midi(path: Path, midi_note: int, hold_sec: float = 1.6) -> None:
    """Writes a minimal valid Type-0 MIDI file playing a single Grand Piano note."""
    ticks_per_beat = 480
    # 120 BPM => 500000 us per beat => 960 ticks/sec
    hold_ticks = int(hold_sec * 960)

    def _vlq(val: int) -> bytes:
        out = [val & 0x7F]
        val >>= 7
        while val:
            out.append((val & 0x7F) | 0x80)
            val >>= 7
        return bytes(reversed(out))

    track = bytearray()
    # Tempo: 120 BPM
    track += b"\x00\xFF\x51\x03\x07\xA1\x20"
    # Program change 0 (Acoustic Grand Piano) on ch 0
    track += b"\x00\xC0\x00"
    # Note on
    track += b"\x00\x90" + bytes([midi_note, 100])
    # Note off after hold_ticks
    track += _vlq(hold_ticks) + b"\x80" + bytes([midi_note, 0])
    # Extra tail
    track += _vlq(480) + b"\xFF\x2F\x00"

    header = b"MThd" + struct.pack(">IHHH", 6, 0, 1, ticks_per_beat)
    track_chunk = b"MTrk" + struct.pack(">I", len(track)) + bytes(track)
    path.write_bytes(header + track_chunk)


def generate_piano_synth_fallback(midi_note: int, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Clean multi-harmonic piano synthesis fallback when FluidSynth is not installed."""
    f0 = 440.0 * (2.0 ** ((midi_note - 69) / 12.0))
    dur = 1.8
    n = int(sr * dur)
    t = np.arange(n) / sr
    sig = np.zeros(n, dtype=np.float64)

    # Inharmonicity factor B for piano strings
    B = 0.00025 * (2.0 ** ((midi_note - 60) / 24.0))
    max_harm = min(14, int((sr * 0.42) / f0))

    for k in range(1, max_harm + 1):
        fk = f0 * k * np.sqrt(1.0 + B * k * k)
        amp = (1.0 / (k ** 1.35)) * (1.0 + 0.15 if k == 2 else 1.0)
        tau = max(0.06, 1.35 / (k ** 0.85) * (60.0 / max(36, midi_note)))
        # Slight unison string detuning for warmth
        partial = (
            0.55 * np.sin(2 * np.pi * fk * t)
            + 0.45 * np.sin(2 * np.pi * (fk * 1.0007) * t + 0.3)
        )
        sig += amp * partial * np.exp(-t / tau)

    # Hammer attack envelope (2.5ms rise)
    attack_n = max(1, int(0.0025 * sr))
    sig[:attack_n] *= np.linspace(0.0, 1.0, attack_n)
    # Soft fade-out at tail
    fade_n = int(0.08 * sr)
    sig[-fade_n:] *= np.linspace(1.0, 0.0, fade_n)

    peak = np.max(np.abs(sig)) + 1e-9
    return ((sig / peak) * 0.85).astype(np.float32)


def _find_soundfont() -> Path | None:
    if not shutil.which("fluidsynth"):
        return None
    for cand in SOUNDFONT_CANDIDATES:
        if cand.exists():
            return cand
    return None


def generate_piano_samples(output_dir: Path) -> str:
    sf2 = _find_soundfont()
    if sf2 is not None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            for midi in PIANO_ANCHOR_MIDIS:
                mid_file = tmp_path / f"note_{midi}.mid"
                raw_wav = tmp_path / f"note_{midi}.wav"
                _write_single_note_midi(mid_file, midi, hold_sec=1.5)
                subprocess.run(
                    [
                        "fluidsynth",
                        "-ni",
                        "-g", "1.1",
                        "-r", str(SAMPLE_RATE),
                        "-F", str(raw_wav),
                        str(sf2),
                        str(mid_file),
                    ],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                data, sr = sf.read(raw_wav, dtype="float32")
                if data.ndim > 1:
                    data = data.mean(axis=1)
                # Trim leading silence and normalize gently
                nonzero = np.where(np.abs(data) > 0.002)[0]
                if len(nonzero) > 0:
                    start = max(0, int(nonzero[0]) - 32)
                    data = data[start : start + int(sr * 1.75)]
                peak = float(np.max(np.abs(data)) + 1e-9)
                if peak > 0.01:
                    data = (data / peak) * 0.85
                sf.write(output_dir / f"piano_{midi}.wav", data, sr, subtype="PCM_16")
        return f"fluidsynth ({sf2.name})"

    for midi in PIANO_ANCHOR_MIDIS:
        sig = generate_piano_synth_fallback(midi, SAMPLE_RATE)
        sf.write(output_dir / f"piano_{midi}.wav", sig, SAMPLE_RATE, subtype="PCM_16")
    return "synth-fallback"


def generate_all_samples(output_dir: Path) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)
    custom_clap = Path(__file__).resolve().parent / "assets" / "clap_custom.wav"
    if custom_clap.exists():
        shutil.copy2(custom_clap, output_dir / "clap.wav")
        clap_src = custom_clap.name
    else:
        sf.write(output_dir / "clap.wav", generate_clap(), SAMPLE_RATE, subtype="PCM_16")
        clap_src = "synth"
    sf.write(output_dir / "click_high.wav", generate_woodblock(1380.0), SAMPLE_RATE, subtype="PCM_16")
    sf.write(output_dir / "click_low.wav", generate_woodblock(940.0), SAMPLE_RATE, subtype="PCM_16")
    mode = generate_piano_samples(output_dir)
    print(f"[samples] Generated clap ({clap_src}), clicks, and {len(PIANO_ANCHOR_MIDIS)} piano anchors via {mode} -> {output_dir}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    generate_all_samples(args.output)
