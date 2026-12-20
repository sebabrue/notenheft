# Stage 1: Frontend bauen
FROM node:22-alpine AS frontend-builder
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci || npm install
COPY frontend/ ./
RUN npm run build

# Stage 2: Schlankes Python-Runtime-Image (1 Container)
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# Nur Audio-Pakete (libsndfile + kompaktes Piano-SoundFont für echte Klavier-Samples)
RUN apt-get update && apt-get install -y --no-install-recommends \
    libsndfile1 \
    fluidsynth \
    timgm6mb-soundfont \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/ ./
COPY --from=frontend-builder /frontend/dist /app/static

# Audio-Samples (Klatschen, Woodblock, echtes Multi-Sample-Klavier) einmalig beim Build erzeugen
RUN python -m app.core.generate_samples --output /app/app/core/samples

RUN mkdir -p /data

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
