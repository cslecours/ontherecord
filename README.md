# ontherecord

Lightweight, self-hosted radio stream archiver, continuous DVR player, clip exporter, speech transcription pipeline, and searchable broadcast index written in Go, native Web Components, and Python/OpenVINO.

## Features

- **Show-driven recording (`ontherecord serve`):** Supervises one `ffmpeg` pipeline per configured station, encoding live Icecast/HLS streams (with HLS master-playlist preflight resolution) to **32 kbps Opus mono** in 15-minute `.ogg` chunks tagged automatically with the active show.
- **Crash-safe atomic ingestion & stall watchdog:** Records into `/audio/.tmp/*.part.ogg`, flushes Ogg pages every 2s, detects silent output stalls, reconnects with capped backoff, and salvages partial chunks on restart or `SIGTERM`.
- **Quota-managed storage (`StorageBackend`):** Stores chunks using deterministic S3-compatible object keys (`stations/<id>/<YYYY>/<MM>/<DD>/<ts>.ogg`) on local filesystem/ZFS with FIFO watermark pruning (`soft_cap_gb` -> `low_watermark_gb`) while preserving metadata and transcripts indefinitely.
- **Continuous DVR Player & Quote-to-Clip Trimmer (`/listen`):** Zero-dependency Native Web Components UI featuring a 24h/zoomed timeline scrubber, gapless cross-chunk dual-`<audio>` playback, playback speed controls, live wall-clock readout, synced clickable transcript with `[In]`/`[Out]` quote snapping, and `.ogg`/`.mp3` clip export (`GET /api/clip`).
- **Accent-Insensitive & Fuzzy Transcript Search (`/search`):** Powered by PostgreSQL 18 (`unaccent`, French `tsvector` FTS, and `pg_trgm` trigram similarity), finding mentions of people, topics, or quotes even with missing accents or slight spelling variations — and jumping straight into playback with 3s of lead-in context.
- **DB-Backed Live Settings & YAML Backup (`/settings`):** Add/edit stations, show schedules, and Whisper proper-noun glossaries directly in the UI with instant zero-downtime recorder reload and 1-click YAML export/import.
- **24/7 Idle-Aware OpenVINO GPU Transcriber (`services/transcriber/`):** Decoupled pull-based worker running Silero VAD (ONNX) + `openvino-genai` Whisper (`whisper-large-v3-turbo-int4-ov` on Intel iGPU `/dev/dri`) at `nice 19`, automatically pausing when host CPU load is high or during configured maintenance blackout windows, with 10s cross-chunk boundary overlap and lease heartbeats.
- **SMTPS outage & storage alerts:** Deduplicated stream-down, recovery, and storage-cap emails over Implicit TLS (`:465`), STARTTLS (`:587`), or plain SMTP.
- **Stream soak-tester (`ontherecord probe`):** Pure-Go Icecast + HLS + `.pls`/`.m3u` soak-test CLI (zero external dependencies) for verifying live stream stability, bitrates, stalls, and CDN disconnects.

## Quick Start

```bash
# Build frontend assets (Node 26 LTS + Vite) and run all Go tests with race detector
cd web && npm ci && npm run build && cd ..
make test

# Build local binary
make build

# Run the recorder daemon locally (requires ffmpeg & ffprobe in PATH)
cp config.example.yaml config.yaml
./dist/ontherecord serve --config ./config.yaml
```

Then open `http://127.0.0.1:8080`.

### Migrating from SQLite to PostgreSQL 18

Set `database.driver: "postgres"` and leave `database.path: "/data/ontherecord.db"` pointing to your existing SQLite database. On first startup against an empty PostgreSQL database, `ontherecord serve` automatically imports all existing chunks, station state, and alert history idempotently. You can also trigger migration manually:

```bash
ontherecord import-sqlite --config /etc/ontherecord/config.yaml --sqlite /data/ontherecord.db
```

## Stream Soak-Test (`ontherecord probe`)

```bash
./dist/ontherecord probe \
  --stream station-alpha=https://stream.example.invalid/live.m3u8 \
  --duration 15m \
  --log-interval 1m \
  --save-sample 30s
```

You can also pass a batch file via `--file streams.txt` (see `streams.example.txt`).

## Roadmap

- **Phase 0 (Done):** Pure-Go stream probe CLI.
- **Milestone 1 (Done):** Scheduled `ffmpeg` -> Opus recorder daemon, SQLite (WAL), 500 GB watermark retention, SMTPS alerts, continuous DVR timeline player + clip trimmer (Native Web Components), hardened Dockerfile + Trivy-gated GHCR CI.
- **Milestone 2 (Done):** PostgreSQL 18 (`unaccent` + `pg_trgm` + French FTS), DB-backed Settings UI with live recorder reload + YAML backup, pull-based worker API, 24/7 idle-aware OpenVINO GPU + Silero VAD transcriber container, `/search` UI, and synced transcript with quote-to-clip snapping.
- **Milestone 3 (Planned):** Optional S3/R2 cold-tier audio backend and watchlist alerts for tracked names/topics.
