# ontherecord Roadmap & Backlog

This document tracks both the **active next milestones** and **parked/future ideas** so every promising direction stays recorded without losing focus on zero-budget, self-hosted reliability.

---

## Shipped Highlights

- **Core Recorder & Storage (Phase 0 – M1):** `ontherecord probe` soak-tester, show-scheduled `ffmpeg` → 32 kbps Opus mono 15m chunks, crash-safe `.part.ogg` ingestion & stall watchdog, localfs FIFO watermark retention, SMTPS outage/storage alerts, continuous dual-`<audio>` DVR player, and quote trimmer.
- **PostgreSQL 18 + Transcription Pipeline (M2):** Accent-insensitive French FTS + `pg_trgm` fuzzy search, DB-backed live Settings UI (`LISTEN/NOTIFY`) + YAML backup, pull-based worker API (`SKIP LOCKED`), 24/7 idle-aware OpenVINO iGPU + Silero VAD transcriber, Apple Silicon MLX & `whisper-server` burst workers, and live worker fleet dashboard.
- **Editorial Intelligence & Clips (M3A):** Search alias query expansion, hybrid FR/EN entity extraction (`PERSON`/`ORG`), `/mentions` daily leaderboard + drill-down playback, watchlist hit feed + cooldown-deduplicated SMTPS alerts, Saved Clips library (`/clips`), Shows catalog & episode browser (`/shows`), and transcript export (`txt`, `md`, `srt`, `vtt`).
- **Semantic Search, Voice-Indexed Speakers & Unified Pipelines:**
  - `pgvector` HNSW sliding-window embeddings with bundled local ONNX `services/embedder` (or Ollama / OpenAI-compatible endpoints), Reciprocal Rank Fusion (RRF) hybrid search, Related Coverage (`/api/related`), and an embedding job state machine.
  - Standalone speaker diarization worker (`services/diarizer`), multi-exemplar `pgvector` voiceprints, show-prior auto-matching, speaker triage/deduplication/merge/bulk-delete UI (`/speakers`), and manual segment reassignment.
  - Unified System Overview & Pipelines dashboard (`/system`, `/system/pipelines`, `/system/chunks`) and split-role production Compose stack (`compose.prod.yaml`).

---

## Active Next Milestones (Zero-LLM, Zero External API Cost)

Everything in this section runs entirely on existing self-hosted infrastructure (Go, PostgreSQL 18 + `pgvector`, `services/embedder`, `services/diarizer`, and Web Components):

### 1. Unified People Graph (`Speakers ↔ Mentions ↔ Search`)
- Link voice-indexed speaker profiles (`speakers`) to canonical `PERSON` mention entities (auto-matched by normalized name/aliases with an explicit `linked_entity_norm` override).
- Wire `SpeakerID` filtering into `SearchSemanticWindows` so speaker filters work across Keyword, Semantic, and Hybrid search modes.
- Enrich `/speakers` detail views with both **Spoken Appearances** (show airtime breakdown, quotes, 1-click "Search everything they said") and **Mentioned On Air** (mention count + jump-to-listen excerpts), with reciprocal links from `/mentions` back to voice profiles.

### 2. Semantic & Speaker-Aware Watchlists
- Extend `watchlist_rules` beyond literal keywords/aliases to support:
  - **Voiceprint triggers** (post-diarization): fire whenever a tracked speaker goes on air on any monitored station.
  - **Semantic concept triggers** (post-embedding): embed the rule's concept prompt once via `services/embedder` and match newly embedded `transcript_windows` via `pgvector` cosine similarity.
- Tag `watchlist_hits` with `match_kind` (`term` | `speaker` | `semantic`), `match_score`, and `speaker_id`, reusing the existing hit feed and cooldown-deduplicated SMTPS alert machinery.

### 3. Cross-Station Story Radar ("Today's Stories" — Zero-LLM)
- Pure-Go cosine-similarity clustering over a day's `transcript_windows` embeddings to automatically surface shared stories covered across ≥ 2 stations.
- Automatic cluster labeling using co-occurring NER `transcript_entities`, distinctive FR/EN TF-IDF keyphrases, and the highest-centrality (medoid) excerpt—no LLM required.
- Exposed via `GET /api/stories` and surfaced alongside Mentions with clickable per-station jump-to-listen timeline pills.

### 4. Mobile / Commuter PWA & Media Session API
- Add `manifest.webmanifest`, installable PNG icons (`192x192`, `512x512`), and a minimal app-shell Service Worker that strictly bypasses `/audio/*`, `/api/*`, and `Range` requests so byte-range scrubbing never breaks.
- Integrate `navigator.mediaSession` in `player-controller.ts` for lock-screen / CarPlay metadata (show name, station, active speaker) and hardware playback controls (`play`, `pause`, ±15s, ±5m).

### 5. On-Demand URL & Podcast RSS Feed Ingest
- **Direct Audio URL Ingest (`POST /api/ingest/url`):** Download & transcode a one-off MP3/M4A/OGG/WAV URL via `ffmpeg` into standard 32 kbps Opus chunks that flow through the existing transcribe → diarize → embed → clip pipeline.
- **Podcast RSS Feed Polling:** Optional `podcast_rss` source mode that polls `<enclosure>` items, deduplicates by GUID, and indexes episodes directly into `/shows` alongside live radio captures.

### 6. Generic External Schedule Sync (`schedule_source`)
- Fully specified in [SCHEDULE_SYNC_PROPOSAL.md](SCHEDULE_SYNC_PROPOSAL.md): pull station show lineups from external JSON/YAML feeds with ETag caching, local `record: false` override preservation, dry-run Preview & Apply UI, and background auto-sync.

---

## Near-Term Storage & Ingestion Backlog

### S3 / Cloudflare R2 Cold-Tier Storage (Milestone 3B)
- Implement an S3/R2 `storage.Backend` alongside `LocalFS` (already sharing S3-compatible deterministic `ObjectKey` paths) with hot-to-cold lifecycle tiering: instead of FIFO-deleting aging chunks at `soft_cap_gb`, offload them to object storage and stream transparently on demand with local caching—enabling a permanent multi-year audio archive at low cost.

### Near-Real-Time / Demand-Driven Live Captions
Today chunks wait for the 15-minute `.part.ogg` boundary to close before ingestion and transcription (~15–20 min latency). Preferred design:
- **Demand-Driven Live Captions with Queue Preemption (Preferred):** Only activates while at least one listener is tuned into a station via `LiveHub` (with a ~2-minute idle cooldown before resuming background work so refreshes don't thrash queues).
  - **Recorder untouched:** The 15-minute canonical recording pipeline continues undisturbed (zero audio gaps, full diarization context preserved).
  - **Preemption of heavy background queues:** While a live session is active, `web` pauses diarization (`ClaimNextSpeakerJob` → `204`) and semantic embedding, prioritizes 60s (or 30s) rolling live slices ahead of 15m batch transcription, and can return `{"preempt": true}` on worker heartbeats so an in-flight batch chunk releases its lease cleanly.
  - **Ephemeral draft layer:** Live slices write into `live_transcript_segments` (merged seamlessly into `GET /api/transcript` past the last finalized chunk) and auto-prune once the overlapping 15-minute canonical chunk finishes `transcript_status = 'done'`.
  - **Synced Captions UX:** Pair with a **"Synced Captions (~75s behind live)"** toggle on `/listen` so live playback tracks the ~60s slice + Whisper inference delay for near-real-time synced captions without 24/7 wasted compute.
- **Alternative — Per-Station Shorter `chunk_minutes` (e.g., 3–5 min):** Simpler config override for unattended fast watchlist alerts on priority stations, at the cost of 3–5× more chunks and shorter single-chunk context for speaker diarization.

### Ad, Music & Jingle Detection
- Flag non-speech music blocks, station IDs, and commercial breaks during VAD/diarization so the DVR player can offer **auto-skip commercials** and transcripts/embeddings remain noise-free.

---

## Postponed — Optional LLM Layer (Requires Local LLM Hardware or API Budget)

Kept intentionally separate and optional until local GPU capacity or external API budget makes sense (mirroring the provider-agnostic `embeddings:` config pattern):

- **Episode Chapterization:** Auto-segment 2–3 hour broadcasts into clickable topic chapters (headline, short summary, timestamps, speakers) rendered on the `/shows` episode page and `/listen` timeline.
- **Daily / Morning Briefings:** Automated cross-station digest summarizing top stories, notable quotes, new voices, and watchlist highlights.
- **Optional Story Radar Title Polish:** Upgrade zero-LLM cluster labels into crisp editorial headlines when an LLM endpoint is configured.

---

## Future — Sharing, Publishing, Integrations & Multi-User

Deferred for now while focusing on single-operator broadcast intelligence:

- **Private Podcast RSS Feeds:** Serve authenticated RSS/Podcast feeds per show, watchlist rule, or saved-clip tag for listening in Apple Podcasts / Overcast / Pocket Casts.
- **Shareable Saved Clips & Audiograms:** Optional signed read-only clip links with OpenGraph cards and `ffmpeg`-rendered `.mp4` audiograms with waveform + burned-in synced transcript captions.
- **Modern Alert Channels & Webhooks:** Add generic webhook, Slack, Discord, Telegram, and `ntfy` sinks alongside SMTPS in `internal/alerts`.
- **MCP Server over the Archive:** Expose read-only MCP tools (`search_broadcasts`, `get_transcript`, `list_mentions`, `speaker_appearances`, `find_related`) so AI assistants can query transcripts and pull timestamped quotes.
- **Lightweight Role-Based Auth:** Optional reverse-proxy forward auth (`Remote-User` / `X-Auth-Request-Email`) or token-scoped roles (`viewer`, `editor`, `admin`) to allow safe read-only sharing while locking down `/settings`, speaker merges, and deletions.
