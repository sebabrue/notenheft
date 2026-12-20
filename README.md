# Notenheft – Takt-Screenshot zu Audio

Eine leichtgewichtige, selbst gehostete Web-App für den Musikunterricht, Gehörbildung und Rhythmus-Übungen.

Einen Takt-Ausschnitt einfach per **Strg + V** (oder Drag & Drop) einfügen – **Notenheft** erkennt Notenwerte, Pausen, Tonhöhen und **leere Lückentakte** automatisch über **Groq Vision**, stellt sie interaktiv dar und spielt sie mit synchroner Takt- & Noten-Hervorhebung als **Klatschen** oder **Klavier** ab.

---

## Features

- **Einfacher 3-Schritt-Ablauf:** Screenshot einfügen (`Strg + V` überall auf der Seite) → automatische Notenerkennung → abspielen & mitklatschen.
- **Lückentakte bleiben erhalten:** Leere Takte zum Ausfüllen werden nicht verworfen, sondern als eigene Takte angezeigt und im Takt mitgezählt.
- **Kinderfreundlicher Vorführ-Modus:**
  - Großer, klarer **Vorzähler** (`1 · 2 · 3 · 4`), bevor der erste Takt startet.
  - Verzögerungsfreies, latenzkompensiertes Hervorheben des aktiven Takts und der aktuellen Note.
  - Nahtloser **Loop**, **Tempo-Regler** (40–200 BPM), **Klatschen** (echtes akustisches Sample) & **Klavier** (Multi-Sample-Piano).
- **Versteckter Bearbeitungsmodus:** Standardmäßig aufgeräumte Ansicht – per Klick auf **Bearbeiten** öffnet sich der Rhythmus-Baukasten (Ganze bis 16tel, Achtel-/16tel-Gruppen, Triolen, Pausen, Punktierungen, Mini-Klaviatur inkl. Zweiklang/Intervall).
- **MP3- & WAV-Export:** Deterministischer Audio-Export pro Takt direkt aus dem strukturierten Notenmodell.
- **Multi-Account-System:** Eigene Konten pro Lehrperson mit Login, sicherem `scrypt`-Passwort-Hashing, `HttpOnly`-Session-Cookies und optionalem **Registrierungs-Code** (`REGISTRATION_CODE`).
- **Ressourcenschonend:** Ein einziger Docker-Container mit SQLite (WAL-Modus) – ideal für kleine Home-Server, Mini-PCs oder Raspberry-Pi-Alternativen.

---

## Tech-Stack

| Bereich | Technologie |
|---|---|
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS, VexFlow 4, Web Audio API |
| **Backend** | Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.0, SQLite (WAL) |
| **Notenerkennung** | Groq Vision API (`qwen/qwen3.8-27b`, ein gemeinsamer API-Key für alle Konten) |
| **Audio-Rendering** | Web Audio API (Browser) + NumPy, SoundFile, `lameenc`, FluidSynth (`TimGM6mb.sf2`) |
| **Deployment** | Single-Container Docker Compose |

---

## Schnellstart mit Docker

### Voraussetzungen
- Docker & Docker Compose
- Ein kostenloser [Groq API-Key](https://console.groq.com/keys) *(optional – ohne Key funktioniert die App offline im manuellen Modus)*

### Installation & Start

```bash
git clone <repo-url> noten
cd noten

cp .env.example .env
nano .env
```

In `.env` mindestens `GROQ_API_KEY` und den gewünschten `REGISTRATION_CODE` setzen, anschließend starten:

```bash
docker compose up -d --build
```

Die Anwendung ist danach unter `http://localhost:8420` (bzw. im lokalen Netzwerk unter `http://<server-ip>:8420`) erreichbar.

---

## Konfiguration (`.env`)

| Variable | Standard | Beschreibung |
|---|---|---|
| `APP_HOST_PORT` | `8420` | Port auf dem Host (`0.0.0.0:8420`) |
| `GROQ_API_KEY` | *(leer)* | Gemeinsamer Groq API-Key für alle Benutzerkonten |
| `GROQ_MODEL` | `qwen/qwen3.8-27b` | Multimodales Groq-Vision-Modell |
| `GROQ_API_BASE_URL` | `https://api.groq.com/openai/v1` | Basis-URL der Groq API |
| `GROQ_TIMEOUT_SECONDS` | `60` | Timeout pro Erkennungsanfrage in Sekunden |
| `REGISTRATION_CODE` | `schule2026` | Einladungs-Code für neue Registrierungen (leer = offene Registrierung) |
| `AI_MAX_REQUESTS_PER_HOUR` | `30` | Fair-Use-Limit für KI-Erkennungen pro Konto und Stunde (`0` = unbegrenzt) |
| `SESSION_SECRET` | *(auto)* | Secret für Session-Cookies (wird automatisch persistent in `/data/.session_secret` erzeugt, falls leer) |
| `MAX_UPLOAD_MB` | `15` | Maximale Bildgröße für Screenshots in MB |

---

## Tastenkürzel

| Taste | Funktion |
|---|---|
| `Strg + V` | Takt-Screenshot aus der Zwischenablage einfügen & erkennen |
| `Leertaste` | Abspielen / Stopp |
| `1`, `2`, `4`, `8`, `6` | Ganze, Halbe, Viertel, Achtel, Sechzehntel einfügen *(im Bearbeitungsmodus)* |
| `R` | Viertelpause einfügen *(im Bearbeitungsmodus)* |
| `.` | Punktierung umschalten *(im Bearbeitungsmodus)* |
| `↑` / `↓` | Tonhöhe halbtonweise verschieben *(im Klavier-Bearbeitungsmodus)* |
| `Backspace` / `Entf` | Markierte oder letzte Note im Takt entfernen *(im Bearbeitungsmodus)* |

---

## Eigener Klatsch-Sound

Das verwendete Klatsch-Sample liegt unter `backend/app/core/assets/clap_custom.wav` (`44100 Hz`, Mono, PCM-16, ohne führende Stille). Um es auszutauschen, einfach die Datei ersetzen und das Docker-Image neu bauen.

---

## Reverse Proxy (Nginx + HTTPS)

Beispiel-Konfiguration für den Betrieb hinter Nginx (die Authentifizierung erfolgt direkt über das eingebaute Login-System der App):

```nginx
server {
    listen 443 ssl;
    server_name noten.example.com;

    client_max_body_size 20M;

    location / {
        proxy_pass http://127.0.0.1:8420;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }

    # SSL-Zertifikate (z. B. via Certbot / Let's Encrypt)
}
```

---

## Lokale Entwicklung & Tests

### Backend (Python 3.12)
```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt

# Tests ausführen
PYTHONPATH=backend .venv/bin/pytest -v backend/app/tests

# Entwicklungsserver starten
DATA_DIR=./data PYTHONPATH=backend .venv/bin/uvicorn app.main:app --reload --port 8420
```

### Frontend (Node 22+)
```bash
cd frontend
npm install
npm run dev      # Vite Dev-Server auf http://localhost:5173 (Proxy -> :8420)
npm run build    # TypeScript-Check + Production-Build
```

---

## Projektstruktur

```text
.
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── backend/
│   ├── requirements.txt
│   └── app/
│       ├── main.py                  # FastAPI App & SPA-Auslieferung
│       ├── config.py                # Konfiguration (.env)
│       ├── db.py                    # SQLite WAL & automatische Migration
│       ├── models.py                # ORM-Modelle (User, Snippet)
│       ├── schemas.py               # Pydantic-Schemas
│       ├── api/
│       │   ├── auth.py              # Login, Registrierung, Logout
│       │   └── snippets.py          # Screenshot-Analyse, CRUD, WAV/MP3-Export
│       ├── core/
│       │   ├── auth.py              # scrypt-Hashing & signierte Cookies
│       │   ├── music_validator.py   # Exakte Fraction-Validierung & Timeline
│       │   ├── vision_extractor.py  # Groq Vision Client (qwen/qwen3.8-27b)
│       │   ├── audio_renderer.py    # Deterministischer WAV/MP3-Renderer
│       │   ├── generate_samples.py  # Sample-Generator (Clap, Click, Piano)
│       │   └── assets/              # Benutzerdefinierter Klatschton
│       └── tests/                   # Pytest-Suite
└── frontend/
    └── src/
        ├── App.tsx                  # Hauptansicht, Vorführ- & Bearbeitungsmodus
        ├── api/client.ts            # REST-Client
        ├── audio/engine.ts          # Web Audio API Scheduler (latenzkompensiert)
        ├── types/music.ts           # TypeScript-Datenmodell
        └── components/
            ├── AuthScreen.tsx       # Login & Registrierung
            ├── StaffNotation.tsx    # VexFlow-Rendering & Live-Highlight
            └── FloralDecor.tsx      # Schulheft-Illustrationen
```

---

## Lizenz

Private / Open-Source Nutzung nach eigener Wahl (z. B. MIT).
