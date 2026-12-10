# ontherecord

Lightweight, self-hosted radio stream archiver, storage manager, and stream diagnostics CLI written in Go.

## Features (Milestone 1)

- **Show-driven recording (`ontherecord serve`):** Supervises one `ffmpeg` pipeline per configured station, encoding live Icecast/HLS streams to **32 kbps Opus mono** (with per-station bitrate/channel overrides) in clean 15-minute `.ogg` chunks tagged automatically with the active show.
- **Crash-safe atomic ingestion & stall watchdog:** Records into `/audio/.tmp/*.part.ogg`, checks for silent output stalls, restarts with capped backoff, and salvages partial chunks on restart or `SIGTERM`.
- **Quota-managed storage (`StorageBackend`):** Stores chunks using deterministic S3-compatible object keys (`stations/<id>/<YYYY>/<MM>/<DD>/<ts>.ogg`) on local filesystem/ZFS with FIFO watermark pruning (`soft_cap_gb` -> `low_watermark_gb`) while preserving metadata history in SQLite (WAL mode).
- **SMTPS outage & storage alerts:** Deduplicated stream-down, recovery, and storage-cap emails over Implicit TLS (`:465`), STARTTLS (`:587`), or plain SMTP.
- **Read-only LAN Web UI:** Live station status dashboard, storage usage gauge, filterable recordings browser, HTTP Byte-Range `<audio>` playback, JSON API (`/api/status`, `/api/chunks`), and `/healthz`.
- **Stream soak-tester (`ontherecord probe`):** Pure-Go Icecast + HLS + `.pls`/`.m3u` soak-test CLI (zero external dependencies) for verifying live stream stability, bitrates, stalls, and CDN disconnects.

## Quick Start

```bash
# Run all unit tests with race detector
make test

# Build local binary and static Linux amd64 binary
make build
make build-linux-amd64

# Run the recorder daemon locally (requires ffmpeg & ffprobe in PATH)
cp config.example.yaml config.yaml
./dist/ontherecord serve --config ./config.yaml
```

Or run via Docker Compose:

```bash
cp config.example.yaml config.yaml
docker compose up --build
```

Then open `http://127.0.0.1:8080`.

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
- **Milestone 1 (Done):** Scheduled `ffmpeg` -> Opus recorder daemon, SQLite (WAL), 500 GB watermark retention, SMTPS alerts, LAN status/playback UI, hardened Dockerfile + Trivy-gated GHCR CI.
- **Milestone 2 (Planned):** S3/R2 cold-tier backend, off-peak speech transcription worker, and searchable transcript index.
