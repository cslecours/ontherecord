# ontherecord

Lightweight, self-hosted radio stream archiver, continuous DVR player, clip exporter, speech transcription & speaker diarization pipeline, and hybrid semantic broadcast index written in Go, native Web Components, and Python/ONNX/OpenVINO.

> **Live Demo:** [ontherecord.cslecours.dev](https://ontherecord.cslecours.dev) — interactive UI backed by an in-browser mock Service Worker (no backend required; edits stay local to your browser session).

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
- **Continuous DVR Player, Live Relay & Quote-to-Clip Trimmer (`/listen`):** Native Web Components UI (rendered with `lit-html`) featuring a persistent bottom player dock, live stream relay (`/api/live/{station}`), 24h/zoomed timeline scrubber, gapless cross-chunk dual-`<audio>` playback, playback speed controls, live wall-clock readout, synced clickable transcript with expandable preview and `[In]`/`[Out]` quote snapping, transcript export (`txt`/`md`/`srt`/`vtt`), Related Coverage sidebar (`/api/related`), and `.ogg`/`.mp3` clip export (`GET /api/clip`).
- **Shows Catalog & Saved Clips Library (`/shows`, `/clips`):** Browse stations by scheduled show and daily episode (with transcription progress and text previews) and curate a tagged library of saved audio quotes & clips that persist independently of audio retention.
- **Hybrid Keyword + Semantic Broadcast Search (`/search`):** Powered by PostgreSQL 18 + `pgvector` (`unaccent`, French `tsvector` FTS, `pg_trgm` trigram similarity, configurable search alias rules, and HNSW cosine similarity over sliding transcript windows fused via Reciprocal Rank Fusion). Works with the bundled self-hosted multilingual ONNX sidecar (`services/embedder`) or any OpenAI-compatible `/v1/embeddings` endpoint (such as Ollama), jumping straight into playback with 3s of lead-in context.
- **Voice-Indexed Speakers & Diarization (`/speakers`, `services/diarizer/`):** Standalone pull-based diarization worker extracting voiceprints matched via `pgvector` with show priors, plus a full speaker management UI for naming, verifying, triaging unnamed voices, scanning/merging duplicates, bulk cleanup, and reassigning individual transcript segments.
- **Mentioned Today & Watchlist Alerts (`/mentions`):** Pure-Go hybrid FR/EN entity extractor (`PERSON`/`ORG`, canonicalized via glossary & search aliases, with an optional worker-NER hook) powering a daily/multi-day mention leaderboard with timestamped drill-down playback, plus a persistent Watchlist Hit Feed and cooldown-deduplicated SMTPS email alerts with `/listen` deep links.
- **DB-Backed Live Settings & YAML Backup (`/settings`):** Add/edit stations, show schedules, Whisper glossaries, search alias rules, and watchlist alert rules directly in the UI with instant zero-downtime recorder reload (`LISTEN/NOTIFY`) and 1-click YAML export/import.
- **24/7 Idle-Aware Transcription Worker (`services/transcriber/`):** Decoupled pull-based worker running Silero VAD (ONNX) + Whisper with 10s cross-chunk boundary overlap, glossary prompting, and 15s live progress heartbeats. Supports three backends out of the box:
  - **OpenVINO (`openvino`, default in Docker):** `whisper-large-v3-turbo-int8-ov` on Intel iGPU (`/dev/dri`) at `nice 19` with VAD window packing, host CPU load gating (`MAX_LOAD_AVG`), and blackout windows.
  - **Apple Silicon (`mlx`, auto-detected on M-series Macs):** Native Metal GPU via `mlx-whisper` (`mlx-community/whisper-large-v3-turbo`) for draining backlogs in parallel.
  - **External Whisper HTTP Server (`whisper_server`):** Offloads inference to `whisper-server` (Vulkan/ROCm/CUDA on Windows or Linux) via `/inference` (`verbose_json`).
- **Unified System Overview & Pipelines Dashboard (`/system`):** Auto-refreshing operational dashboard combining station health, storage retention, raw audio chunks (`/system/chunks`), and live transcription, diarization, and embedding worker queues (`/system/pipelines`) with rolling `× RT` speeds, backlog/ETA tracking, error inspection, and 1-click job retries.
- **Prometheus Metrics & Split-Role Production Stack (`/metrics`, `compose.prod.yaml`):** Zero-dependency OpenMetrics/Prometheus exposition on both `web` and `recorder` roles alongside a production split-role Compose reference (with optional `transcriber`, `diarizer`, and `embedder` profiles) and [operations runbook](docs/OPERATIONS.md).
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

### Local Development with PostgreSQL 18 + `pgvector`

`ontherecord` uses PostgreSQL 18 with `pgvector` (`services/database/`, `unaccent`, `pg_trgm`, French FTS, HNSW vector search, `FOR UPDATE SKIP LOCKED`, and `LISTEN/NOTIFY`). Run the full local dev stack with:

```bash
cp config.example.yaml config.yaml
docker compose up --build
```

For 24/7 split-role production deployments (`recorder` on `:recorder`, read-only `web` on `:latest`, optional Intel iGPU `transcriber`, `diarizer`, and `embedder` profiles, Prometheus `/metrics`, and backups), see [compose.prod.yaml](compose.prod.yaml) and [docs/OPERATIONS.md](docs/OPERATIONS.md).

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
- **Milestone 2 (Done):** PostgreSQL 18 (`unaccent` + `pg_trgm` + French FTS), DB-backed Settings UI with live recorder reload + YAML backup, pull-based worker API, 24/7 idle-aware OpenVINO GPU + Silero VAD transcriber container, Apple MLX & `whisper-server` burst-worker backends, live pipelines dashboard with throughput/ETA/retries, `/search` UI, and synced transcript with quote-to-clip snapping.
- **Milestone 3A (Done):** PostgreSQL 18-only backend + CI integration tests, search alias rules with query expansion, pure-Go hybrid FR/EN NER (`PERSON`/`ORG`) with `/mentions` ("Mentioned Today") leaderboard & drill-down playback, watchlist hit feed + cooldown-deduplicated SMTPS alerts, Saved Clips (`/clips`), Shows catalog (`/shows`), and transcript export (`txt`/`md`/`srt`/`vtt`).
- **Semantic Search, Voice-Indexed Speakers & Unified Pipelines (Done):** `pgvector` sliding-window embeddings + bundled ONNX `services/embedder`, hybrid RRF search & Related Coverage (`/api/related`), embedding job state machine, standalone `services/diarizer` + `/speakers` voiceprint triage/deduplication/merge UI, and unified `/system` + `/system/pipelines` dashboard.
- **Zero-LLM Broadcast Intelligence, People Graph & PWA (Done):** Unified People Graph (`Speakers ↔ Mentions ↔ Search` with speaker-filtered semantic/hybrid search), semantic & speaker-aware watchlists, Zero-LLM Cross-Station Story Radar (`GET /api/stories`), and installable Mobile/Commuter PWA + Media Session lock-screen controls.
- **Next Up & Future Backlog:** On-Demand URL & Podcast RSS Ingest, [External Schedule Sync](docs/SCHEDULE_SYNC_PROPOSAL.md), S3/R2 cold-tier storage (Milestone 3B), demand-driven live captions, and more — see [docs/ROADMAP.md](docs/ROADMAP.md) for the full roadmap and parked ideas.
