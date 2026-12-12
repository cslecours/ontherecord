# ontherecord Operations Runbook

Practical guide for running `ontherecord` 24/7 in production with zero-gap deploys, observability, backups, and transcription fleet tuning.

---

## 1. Split-Role Deployment & Zero-Gap Upgrades

Use [compose.prod.yaml](../compose.prod.yaml) to isolate live recording from the web UI and API:

| Service | Image Tag | Role Flag | `/audio` Mount | Restarts On |
| :--- | :--- | :--- | :--- | :--- |
| `recorder` | `:recorder` | `--role=recorder` | Read-Write | Recorder/store/config/Dockerfile changes & weekly rebuilds only |
| `web` | `:latest` | `--role=web` | **Read-Only** | Every `main` push / release tag |
| `transcriber` | `ontherecord-transcriber:latest` | *(Python worker)* | **Read-Only** | Changes under `services/transcriber/` & weekly rebuilds |

- Station/schedule edits made in `/settings` (on `web`) are pushed to `recorder` instantaneously via PostgreSQL `LISTEN/NOTIFY` — no container restart needed.
- On `SIGTERM`, `recorder` flushes and finalizes active `.part.ogg` staging files; on abrupt power loss, leftover staging files are salvaged automatically on next startup.

### Safe Upgrade Procedure
```bash
# 1. Routine UI/API update (zero recording interruption):
docker compose -f compose.prod.yaml pull web
docker compose -f compose.prod.yaml up -d web

# 2. Recorder update (only when :recorder digest changes):
docker compose -f compose.prod.yaml pull recorder
docker compose -f compose.prod.yaml up -d recorder
```

---

## 2. Backup & Restore

### Configuration & Rules Snapshot
Export all DB-backed stations, show schedules, Whisper glossary, search aliases, and watchlist rules at any time:
```bash
curl -fsSL http://127.0.0.1:8080/api/settings/export.yaml -o ontherecord-settings.yaml
```
Restore via `/settings` → **Import YAML** or `POST /api/settings/import`.

### PostgreSQL 18 Database Backup
```bash
docker compose -f compose.prod.yaml exec -T database \
  pg_dump -U ontherecord -Fc ontherecord > ontherecord-$(date +%Y%m%d).dump
```
Restore into a clean database:
```bash
docker compose -f compose.prod.yaml exec -T database \
  pg_restore -U ontherecord -d ontherecord --clean --if-exists < ontherecord-YYYYMMDD.dump
```

---

## 3. Prometheus Metrics & Monitoring

Both `web` and `recorder` expose zero-dependency Prometheus text metrics at `GET /metrics` and health probes at `GET /healthz`.

### Example `prometheus.yml` Scrape Config
```yaml
scrape_configs:
  - job_name: ontherecord
    scrape_interval: 30s
    static_configs:
      - targets:
          - "ontherecord-web:8080"
          - "ontherecord-recorder:8080"
```

### Key Metrics to Alert On
- `ontherecord_db_up == 0` — Database unreachable.
- `ontherecord_station_status{status="error"} == 1` or `{status="reconnecting"} == 1` for `> 15m` — Live stream outage.
- `ontherecord_storage_used_bytes > ontherecord_storage_soft_cap_bytes` for `> 2h` — Retention sweeper unable to reclaim below soft cap.
- `ontherecord_transcription_chunks{status="failed"} > 0` — Chunks exhausted automatic retries (`3` attempts).
- `ontherecord_worker_online == 0` — Expected 24/7 transcription worker stopped checking in (TTL: 3 minutes).

---

## 4. Transcriber Fleet Tuning & Benchmarking

### Monitoring Workers
The **Workers** card on `/jobs` shows every worker that has checked in via `POST /api/worker/ping` (or claimed/completed a job), including live state (`working`, `idle`, `blackout`, `load throttled`, `offline`/`stopped`), backend/device, host 5-minute load, rolling speed (`× RT`), and completed count.

### Key Environment Variables (`services/transcriber/worker.py`)
- `MAX_LOAD_AVG` (default `2.5` on OpenVINO, `0` on MLX/`whisper_server`): Pauses new claims when host 5-min load exceeds this threshold.
- `BLACKOUT_WINDOWS` (default empty): Comma-separated local windows (e.g. `sun 01:00-02:45, daily 23:30-00:15`) to avoid NAS scrub/backup contention. Configure explicitly for your local maintenance schedule.
- `PACK_VAD_WINDOWS` (default `true`): Packs short Silero VAD speech spans into ~29s windows to cut Whisper encoder overhead on music/ad-heavy broadcasts.
- `PING_INTERVAL_SEC` (default `60`): Frequency of idle/blackout/throttled presence pings.
- `DRAIN_ONLY=true`: Runs a burst worker (e.g. Mac MLX or desktop GPU `whisper-server`) until the queue empties, then exits cleanly and marks itself `stopped`.

### Objective Pipeline Benchmarking (`bench.py`)
Compare models, VAD settings, or OpenVINO upgrades against a recorded chunk using the real production pipeline:
```bash
# Capture a baseline report (OpenVINO iGPU + Silero VAD + packing + hallucination filters)
python3 services/transcriber/bench.py \
  --audio /path/to/chunk.ogg \
  --backend openvino --device GPU \
  --json-out baseline.json

# Compare a candidate run (and optionally compute WER against a reference transcript)
python3 services/transcriber/bench.py \
  --audio /path/to/chunk.ogg \
  --backend mlx \
  --reference reference.txt \
  --compare baseline.json \
  --json-out candidate.json
```

---

## 5. Troubleshooting

- **Verify upstream radio stream stability before adding a station:**
  ```bash
  ontherecord probe --stream my-station=https://stream.example.invalid/live.m3u8 --duration 15m
  ```
- **Chunks stuck in `processing` after a worker crash:** Leases expire automatically (`LEASE_MINUTES`, default 30m) and are reclaimed by the next `POST /api/worker/claim`.
- **Bulk-retry failed chunks:** Click **Retry All Failed** in `/jobs` or call `POST /api/jobs/retry-failed`.
- **Backfill entity mentions after editing glossary/aliases:** Click **Re-index** on `/mentions` or call `POST /api/mentions/reindex` with `{"days": 7}`.
