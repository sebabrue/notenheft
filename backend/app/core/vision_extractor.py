"""
Groq Vision extractor (default: qwen/qwen3.8-27b) for pasted/uploaded music snippet screenshots.
Uses one shared server GROQ_API_KEY across all accounts.
Strictly extracts only notes on staves, ignores boxes/frames, keeps empty bars as empty_bar,
and runs deterministic Fraction-based bar validation.
"""

import base64
from dataclasses import dataclass, field
import json
from pathlib import Path
import re

import httpx

from app.config import settings
from app.core.music_validator import validate_bars
from app.schemas import Bar, MusicEvent, PlaybackMode, StaffType, TimeSignature, TupletSpec


SYSTEM_PROMPT = """Du bist ein sehr präziser Musik-Noten- und Rhythmus-Leser für Schul-Arbeitsblätter.
Analysiere den hochgeladenen Bildausschnitt (einzelner Takt oder kurze Notenzeile) und gib AUSSCHLIESSLICH gültiges JSON zurück.

STRIKTE REGELN:
1. NUR NOTEN AUF DEN NOTENLINIEN: Extrahiere ausschließlich Noten und Pausen, die auf echten 1-Linien- oder 5-Linien-Notensystemen stehen.
2. BOXEN & KÄSTCHEN IGNORIEREN: Ignoriere sämtliche Inhalte in separaten Rahmen, Baustein-Boxen oder Ankreuz-Kästchen komplett.
3. LEERE TAKTE BEHALTEN: Wenn ein Takt leer ist (Lückentakt zum Ergänzen), MUSS er als eigener Takt in "bars" mit "events": [] erhalten bleiben! Niemals weglassen!
4. MODUS:
   - 1-Linien-Rhythmuszeile oder reine Rhythmusnoten ohne Tonhöhen -> playback_mode: "clap", staff_type: "rhythm_1line", pitches: [].
   - 5-Linien-System mit Violinschlüssel/Bassschlüssel, Intervallen oder Melodie -> playback_mode: "piano", staff_type: "treble_5line" oder "bass_5line", und exakte MIDI-Tonhöhen in "pitches" (C4=60, D4=62, E4=64, F4=65, G4=67, A4=69, H4/B4=71, C5=72) sowie "pitch_names" (z. B. ["C4", "E4"]). Bei gleichzeitigen Intervallen mehrere Pitches im selben Event angeben.
5. NOTENWERTE & TEMPO:
   - duration_base: 1 (Ganze), 2 (Halbe), 4 (Viertel), 8 (Achtel), 16 (Sechzehntel), 32 (32tel)
   - dots: 0, 1 oder 2
   - tuplet: null oder {"actual": 3, "normal": 2} für Triolen
   - kind: "note" oder "rest"
   - tie_to_next: true bei Haltebogen zur nächsten Note
   - repeat_start / repeat_end bei Wiederholungszeichen, is_anacrusis bei Auftakt
   - bpm: immer 60 als Standard, außer im Bild steht ausdrücklich eine andere Tempo-Zahl (z. B. ♩ = 80)

Antworte exakt in diesem JSON-Format (ohne zusätzlichen Text):
{
  "title": "kurzer Titel falls sichtbar, sonst null",
  "playback_mode": "clap" | "piano",
  "staff_type": "rhythm_1line" | "treble_5line" | "bass_5line",
  "key_signature": "C",
  "time_signature": {"numerator": 4, "denominator": 4},
  "bpm": 60,
  "bars": [
    {
      "bar_number": 1,
      "is_anacrusis": false,
      "repeat_start": false,
      "repeat_end": false,
      "events": [
        {
          "kind": "note",
          "duration_base": 4,
          "dots": 0,
          "tuplet": null,
          "pitches": [],
          "pitch_names": [],
          "tie_to_next": false,
          "accent": false
        }
      ]
    }
  ]
}"""


@dataclass
class ExtractedSnippet:
    title: str
    playback_mode: PlaybackMode
    staff_type: StaffType
    key_signature: str
    time_signature: TimeSignature
    bpm: int
    bars: list[Bar]
    warnings: list[str] = field(default_factory=list)


def _extract_json(text: str) -> dict:
    # Remove optional <think>...</think> blocks from reasoning models like Qwen 3.8
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", cleaned, flags=re.DOTALL)
    if m:
        cleaned = m.group(1)
    else:
        # Fallback: locate outermost JSON object
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end > start:
            cleaned = cleaned[start : end + 1]
    return json.loads(cleaned)


def _parse_response(data: dict, mode_override: str = "auto") -> ExtractedSnippet:
    ts_raw = data.get("time_signature") or {}
    num = max(1, min(16, int(ts_raw.get("numerator", 4))))
    den = int(ts_raw.get("denominator", 4))
    if den not in (2, 4, 8, 16):
        den = 4
    ts = TimeSignature(numerator=num, denominator=den)

    staff_type = data.get("staff_type", "rhythm_1line")
    if staff_type not in ("rhythm_1line", "treble_5line", "bass_5line"):
        staff_type = "rhythm_1line"

    mode = data.get("playback_mode", "piano" if staff_type != "rhythm_1line" else "clap")
    if mode_override in ("clap", "piano"):
        mode = mode_override
    elif mode not in ("clap", "piano"):
        mode = "clap"

    bars: list[Bar] = []
    for idx, b_raw in enumerate(data.get("bars") or [], start=1):
        events: list[MusicEvent] = []
        for e_raw in b_raw.get("events") or []:
            dur = int(e_raw.get("duration_base", 4))
            if dur not in (1, 2, 4, 8, 16, 32):
                dur = 4
            dots = max(0, min(2, int(e_raw.get("dots", 0))))
            tup_raw = e_raw.get("tuplet")
            tuplet = None
            if isinstance(tup_raw, dict) and tup_raw.get("actual") and tup_raw.get("normal"):
                tuplet = TupletSpec(
                    actual=max(2, min(12, int(tup_raw["actual"]))),
                    normal=max(1, min(12, int(tup_raw["normal"]))),
                )
            kind = "rest" if e_raw.get("kind") == "rest" else "note"
            pitches = [
                int(p) for p in (e_raw.get("pitches") or []) if isinstance(p, (int, float)) and 21 <= int(p) <= 108
            ]
            pitch_names = [str(n) for n in (e_raw.get("pitch_names") or []) if isinstance(n, str)]
            events.append(
                MusicEvent(
                    kind=kind,
                    duration_base=dur,
                    dots=dots,
                    tuplet=tuplet,
                    pitches=pitches,
                    pitch_names=pitch_names,
                    tie_to_next=bool(e_raw.get("tie_to_next", False)),
                    accent=bool(e_raw.get("accent", False)),
                )
            )
        bars.append(
            Bar(
                bar_number=idx,
                is_anacrusis=bool(b_raw.get("is_anacrusis", False)),
                repeat_start=bool(b_raw.get("repeat_start", False)),
                repeat_end=bool(b_raw.get("repeat_end", False)),
                repeat_count=max(2, min(4, int(b_raw.get("repeat_count", 2)))),
                events=events,
            )
        )

    validated_bars, warnings = validate_bars(bars, ts, mode)
    bpm = max(30, min(240, int(data.get("bpm") or 60)))
    title = str(data.get("title") or "").strip()[:120] or "Notenausschnitt"
    return ExtractedSnippet(
        title=title,
        playback_mode=mode,
        staff_type=staff_type,
        key_signature=str(data.get("key_signature") or "C")[:8],
        time_signature=ts,
        bpm=bpm,
        bars=validated_bars,
        warnings=warnings,
    )


def _call_groq(image_b64: str, mime_type: str, prompt: str) -> dict:
    url = f"{settings.groq_api_base_url.rstrip('/')}/chat/completions"
    model = (settings.groq_model or "qwen/qwen3.8-27b").strip()
    data_uri = f"data:{mime_type};base64,{image_b64}"

    payload = {
        "model": model,
        "temperature": 0.1,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": data_uri}},
                ],
            },
        ],
    }
    headers = {
        "Authorization": f"Bearer {settings.groq_api_key.strip()}",
        "Content-Type": "application/json",
    }

    with httpx.Client(timeout=settings.groq_timeout_seconds) as client:
        resp = client.post(url, headers=headers, json=payload)
        if resp.status_code == 400 and "response_format" in resp.text:
            # Graceful retry without strict response_format if a model rejects it
            payload.pop("response_format", None)
            resp = client.post(url, headers=headers, json=payload)
        try:
            resp.raise_for_status()
        except httpx.HTTPStatusError as exc:
            code = exc.response.status_code
            if code == 429:
                raise RuntimeError("Groq-Limit (HTTP 429) kurzzeitig erreicht. Bitte in 1 Minute erneut versuchen.") from None
            if code == 401:
                raise RuntimeError("Groq API-Key ungültig (HTTP 401). Bitte GROQ_API_KEY in .env prüfen.") from None
            raise RuntimeError(f"Groq API-Fehler (HTTP {code}) bei Modell {model}.") from None

        body = resp.json()

    choices = body.get("choices") or []
    if not choices:
        raise RuntimeError(f"Groq ({model}) lieferte keine Antwort.")
    content = choices[0].get("message", {}).get("content", "")
    if not isinstance(content, str) or not content.strip():
        raise RuntimeError(f"Groq ({model}) lieferte eine leere Antwort.")
    return _extract_json(content)


def extract_snippet_from_image(
    image_path: Path,
    mime_type: str = "image/png",
    mode_override: str = "auto",
) -> ExtractedSnippet:
    if not settings.groq_configured:
        ts = TimeSignature(numerator=4, denominator=4)
        mode: PlaybackMode = "piano" if mode_override == "piano" else "clap"
        staff: StaffType = "treble_5line" if mode == "piano" else "rhythm_1line"
        bars, _ = validate_bars([Bar(bar_number=i, events=[]) for i in range(1, 5)], ts, mode)
        return ExtractedSnippet(
            title="Notenausschnitt",
            playback_mode=mode,
            staff_type=staff,
            key_signature="C",
            time_signature=ts,
            bpm=60,
            bars=bars,
            warnings=["Kein GROQ_API_KEY in .env hinterlegt – leere Takte zum Ausfüllen angelegt."],
        )

    img_b64 = base64.b64encode(image_path.read_bytes()).decode("ascii")
    prompt = (
        "Lies die Noten und Rhythmen aus diesem Ausschnitt exakt aus. "
        "Ignoriere Boxen/Kästchen und behalte leere Takte zwingend als leere Takte (events: []). "
        "Gib ausschließlich das angeforderte JSON-Objekt zurück."
    )
    raw = _call_groq(img_b64, mime_type, prompt)
    return _parse_response(raw, mode_override=mode_override)
