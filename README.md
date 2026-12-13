# ontherecord

Lightweight, self-hosted radio stream archiver, continuous DVR player, clip exporter, speech transcription pipeline, and searchable broadcast index written in Go, native Web Components, and Python/OpenVINO.

## Screenshots

![Continuous DVR Player and Synced Transcript](docs/screenshots/listen.png)

| Transcript Search & Alias Expansion | Saved Clips & Quote Library |
| :---: | :---: |
| ![Transcript Search](docs/screenshots/search.png) | ![Saved Clips](docs/screenshots/clips.png) |
| **Mentions & Watchlist Hit Feed** | **Transcription Jobs & Worker Fleet** |
| ![Mentions and Watchlist Hits](docs/screenshots/mentions.png) | ![Transcription Jobs](docs/screenshots/jobs.png) |

<details>
<summary>More screens (System Overview, Raw Chunks, Stations &amp; Intel Settings)</summary>

| System Overview | Raw Audio Chunks |
| :---: | :---: |
| ![System Overview](docs/screenshots/status.png) | ![Raw Audio Chunks](docs/screenshots/chunks.png) |
| **Stations & Show Schedules** | **Watchlist Alerts & Search Aliases** |
| ![Stations Settings](docs/screenshots/settings.png) | ![Watchlist and Aliases Settings](docs/screenshots/settings-intel.png) |

</details>

## Features

- **Show-driven recording (`ontherecord serve`):** Supervises one `ffmpeg` pipeline per configured station, encoding live Icecast/HLS streams (with HLS master-playlist preflight resolution) to **32 kbps Opus mono** in 15-minute `.ogg` chunks tagged automatically with the active show.
- **Crash-safe atomic ingestion & stall watchdog:** Records into `/audio/.tmp/*.part.ogg`, flushes Ogg pages every 2s, detects silent output stalls, reconnects with capped backoff, and salvages partial chunks on restart or `SIGTERM`.
- **Quota-managed storage (`StorageBackend`):** Stores chunks using deterministic S3-compatible object keys (`stations/<id>/<YYYY>/<MM>/<DD>/<ts>.ogg`) on local filesystem/ZFS with FIFO watermark pruning (`soft_cap_gb` -> `low_watermark_gb`) while preserving metadata and transcripts indefinitely.
- **Continuous DVR Player & Quote-to-Clip Trimmer (`/listen`):** Native Web Components UI (rendered with `lit-html`) featuring a 24h/zoomed timeline scrubber, gapless cross-chunk dual-`<audio>` playback, playback speed controls, live wall-clock readout, synced clickable transcript with `[In]`/`[Out]` quote snapping, and `.ogg`/`.mp3` clip export (`GET /api/clip`). A small in-house query cache handles shared status/job data and request deduplication.
- **Accent-Insensitive, Fuzzy & Alias-Expanded Transcript Search (`/search`):** Powered by PostgreSQL 18 (`unaccent`, French `tsvector` FTS, `pg_trgm` trigram similarity, and configurable search alias rules), finding mentions of people, topics, or quotes even with missing accents, acronyms, or spelling variations — and jumping straight into playback with 3s of lead-in context.
- **Mentioned Today & Watchlist Alerts (`/mentions`):** Pure-Go hybrid FR/EN entity extractor (`PERSON`/`ORG`, canonicalized via glossary & search aliases, with an optional worker-NER hook) powering a daily/multi-day mention leaderboard with timestamped drill-down playback, plus a persistent Watchlist Hit Feed and cooldown-deduplicated SMTPS email alerts with `/listen` deep links.
- **DB-Backed Live Settings & YAML Backup (`/settings`):** Add/edit stations, show schedules, Whisper glossaries, search alias rules, and watchlist alert rules directly in the UI with instant zero-downtime recorder reload (`LISTEN/NOTIFY`) and 1-click YAML export/import.
- **24/7 Idle-Aware Transcription Worker (`services/transcriber/`):** Decoupled pull-based worker running Silero VAD (ONNX) + Whisper with 10s cross-chunk boundary overlap, glossary prompting, and 15s live progress heartbeats. Supports three backends out of the box:
  - **OpenVINO (`openvino`, default in Docker):** `whisper-large-v3-turbo-int8-ov` on Intel iGPU (`/dev/dri`) at `nice 19` with VAD window packing, host CPU load gating (`MAX_LOAD_AVG`), and blackout windows.
  - **Apple Silicon (`mlx`, auto-detected on M-series Macs):** Native Metal GPU via `mlx-whisper` (`mlx-community/whisper-large-v3-turbo`) for draining backlogs in parallel.
  - **External Whisper HTTP Server (`whisper_server`):** Offloads inference to `whisper-server` (Vulkan/ROCm/CUDA on Windows or Linux) via `/inference` (`verbose_json`).
- **Live Transcription Jobs & Worker Fleet Dashboard (`/jobs`):** Auto-refreshing view of connected workers (live `working`/`idle`/`blackout`/`load throttled` presence, backend/device, host load), active jobs (stage & progress bar), rolling `× RT` speed, pending audio backlog & catch-up ETA, per-station progress breakdown, error inspection, and 1-click chunk retry.
- **Prometheus Metrics & Split-Role Production Stack (`/metrics`, `compose.prod.yaml`):** Zero-dependency OpenMetrics/Prometheus exposition on both `web` and `recorder` roles alongside a production split-role Compose reference and [operations runbook](docs/OPERATIONS.md).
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

### Local Development with PostgreSQL 18

`ontherecord` uses PostgreSQL 18 as its single database backend (with `unaccent`, `pg_trgm`, French FTS, `FOR UPDATE SKIP LOCKED`, and `LISTEN/NOTIFY`). Run the full local dev stack with:

```bash
cp config.example.yaml config.yaml
docker compose up --build
```

For 24/7 split-role production deployments (`recorder` on `:recorder`, read-only `web` on `:latest`, optional Intel iGPU `transcriber`, Prometheus `/metrics`, and backups), see [compose.prod.yaml](compose.prod.yaml) and [docs/OPERATIONS.md](docs/OPERATIONS.md).

### Running Extra GPU Workers (Backlog Burst / Offload)

Because job claiming uses PostgreSQL `FOR UPDATE SKIP LOCKED`, you can run extra workers on a Mac or desktop GPU in parallel with your 24/7 NAS worker (`DRAIN_ONLY=true` exits cleanly once the queue is empty):

**Apple Silicon Mac (MLX Metal GPU):**

```bash
cd services/transcriber
python3.12 -m venv .venv-mlx
.venv-mlx/bin/pip install -r requirements-mlx.txt

ONTHERECORD_API_URL=https://ontherecord.example.lan \
WORKER_TOKEN='<WORKER_TOKEN>' \
WORKER_ID=mac-m2 \
DRAIN_ONLY=true \
.venv-mlx/bin/python worker.py
```

**Windows / Linux GPU via `whisper-server` (Vulkan / ROCm / CUDA):**

```powershell
# Terminal 1: start whisper-server with your GPU build (keeps model pinned in VRAM)
whisper-server -m ggml-large-v3-turbo.bin --host 127.0.0.1 --port 8178

# Terminal 2: run the lightweight Python worker against whisper-server
cd services\transcriber
py -3.12 -m venv .venv-win
.\.venv-win\Scripts\pip install -r requirements-whisper-server.txt
$env:ONTHERECORD_API_URL = "https://ontherecord.example.lan"
$env:WORKER_TOKEN        = "<WORKER_TOKEN>"
$env:WORKER_ID           = "desktop-gpu"
$env:WHISPER_SERVER_URL  = "http://127.0.0.1:8178/inference"
$env:DRAIN_ONLY          = "true"
.\.venv-win\Scripts\python.exe worker.py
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
- **Milestone 2 (Done):** PostgreSQL 18 (`unaccent` + `pg_trgm` + French FTS), DB-backed Settings UI with live recorder reload + YAML backup, pull-based worker API, 24/7 idle-aware OpenVINO GPU + Silero VAD transcriber container, Apple MLX & `whisper-server` burst-worker backends, live `/jobs` dashboard with throughput/ETA/retries, `/search` UI, and synced transcript with quote-to-clip snapping.
- **Milestone 3A (Done):** PostgreSQL 18-only backend + CI integration tests, search alias rules with query expansion, pure-Go hybrid FR/EN NER (`PERSON`/`ORG`) with `/mentions` ("Mentioned Today") leaderboard & drill-down playback, and watchlist hit feed + cooldown-deduplicated SMTPS alerts.
- **Milestone 3B (Planned):** Optional S3/R2 cold-tier `StorageBackend` with hot-to-cold lifecycle tiering.
