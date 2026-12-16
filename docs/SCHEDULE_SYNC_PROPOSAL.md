# Proposal: Generic External Schedule Sync (`schedule_source`)

## Motivation

Today, show schedules are static weekly rules stored per station in `app_stations.shows_json` and edited manually in `config.yaml` or `/settings`. Maintaining schedules by hand works well for a few stations, but breaks down when broadcasters rotate seasonal lineups or adjust show times.

At the same time, **broadcaster-specific scrapers do not belong inside `ontherecord`**:
- Radio websites frequently change markup, hide behind bot/WAF challenges, or require network-specific logic.
- Keeping `ontherecord` region- and broadcaster-agnostic keeps the core recorder reliable, minimal, and easy to maintain.

This proposal defines a **minimal, generic, durable contract** so `ontherecord` can pull show schedules from any external HTTPS/HTTP feed (for example, a separate community or personal Git repo publishing static JSON/YAML files via GitHub Actions/Pages, or any local script/service).

---

## Design Principles

1. **Zero broadcaster-specific logic in `ontherecord`:** External projects handle fetching/scraping/curating station lineups and publish a simple, versioned feed.
2. **Zero new dependencies:** Implemented in pure Go using `net/http`, `encoding/json`, and `gopkg.in/yaml.v3`.
3. **Fail-safe by default:** Network errors, malformed payloads, or empty feeds never wipe or alter the last known good schedule.
4. **Local control preserved:** Per-show `record: false` overrides made by the operator in `/settings` survive upstream syncs.
5. **Reuse existing reload mechanics:** Synced updates write to `app_stations` and emit `pg_notify`, reusing the existing zero-downtime recorder reload path.

---

## Feed Contract (`schema_version: 1`)

A station's `schedule_source.url` points to a JSON or YAML document (auto-detected via `Content-Type` or extension, or explicit `format`).

```json
{
  "schema_version": 1,
  "station_id": "ici-premiere-montreal",
  "timezone": "America/Toronto",
  "updated_at": "2026-12-16T05:00:00Z",
  "shows": [
    {
      "id": "tout-un-matin",
      "name": "Tout un matin",
      "days": ["weekdays"],
      "start": "05:30",
      "end": "09:00"
    },
    {
      "id": "penelope",
      "name": "Pénélope",
      "days": ["weekdays"],
      "start": "09:00",
      "end": "11:30"
    }
  ]
}
```

### Contract Rules
- `schema_version` (required, integer): Must be `1`. Allows non-breaking evolution later.
- `shows` (required, non-empty array): Same fields and validation rules as `config.Show` (`id`, `name`, `days`, `start`, `end`, optional `record`).
- `timezone` (optional, IANA string): Informational in v1; if present and different from `config.Timezone`, surfaced as a warning in the UI/logs (future versions may support automatic time conversion if needed).
- `station_id` & `updated_at` (optional): Informational metadata for diagnostics and UI display.
- **Size & safety limits:** Response capped at 1 MiB, 15s HTTP timeout, `http://` and `https://` schemes only, validated through existing `config.ValidateStations()`.

---

## Configuration & Data Model

### 1. `config.Station` (`internal/config/config.go`)

Add an optional `ScheduleSource` field to `Station`:

```go
type ScheduleSource struct {
	URL          string `yaml:"url" json:"url"`
	Format       string `yaml:"format,omitempty" json:"format,omitempty"`               // "auto" (default) | "json" | "yaml"
	SyncInterval string `yaml:"sync_interval,omitempty" json:"sync_interval,omitempty"` // e.g. "24h" (default), "0" disables background sync
	AutoApply    *bool  `yaml:"auto_apply,omitempty" json:"auto_apply,omitempty"`       // default false (preview-first) or true
}
```

Example in `config.yaml` / YAML export:

```yaml
stations:
  - id: "station-alpha"
    name: "Example News Station"
    stream_url: "https://stream.example.invalid/alpha/master.m3u8"
    recording_mode: "scheduled_shows_only"
    schedule_source:
      url: "https://example.github.io/radio-schedules/schedules/station-alpha.json"
      sync_interval: "24h"
      auto_apply: true
```

### 2. PostgreSQL Migration (`009_schedule_sync.sql`)

- Add `schedule_source_json JSONB NOT NULL DEFAULT '{}'::jsonb` to `app_stations` (persisted by `ListStations` / `ReplaceStations`).
- Add a separate `station_schedule_sync` table for runtime sync state so `ReplaceStations` (`DELETE` + `INSERT` on `app_stations`) never clobbers sync history or ETags:

```sql
ALTER TABLE app_stations
    ADD COLUMN IF NOT EXISTS schedule_source_json JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS station_schedule_sync (
    station_id TEXT PRIMARY KEY,
    etag TEXT NOT NULL DEFAULT '',
    last_modified TEXT NOT NULL DEFAULT '',
    last_checked_at_utc TIMESTAMPTZ,
    last_synced_at_utc TIMESTAMPTZ,
    last_error TEXT NOT NULL DEFAULT ''
);
```

---

## Merge & Override Semantics

When a feed is fetched and validated:

1. **Reject empty feeds:** If `len(feed.Shows) == 0`, abort and record an error; never clear existing shows.
2. **Preserve local `record` overrides:** For each incoming show whose `id` matches an existing show on the station, if the existing show has `record` explicitly set (e.g. `record: false`), preserve that local `record` value unless the user explicitly resets it.
3. **No-op detection:** Compare the merged `Shows` slice against the current `st.Shows`. If identical, update `last_checked_at_utc` (and `etag`) only—do not rewrite `app_stations` or trigger a `pg_notify` reload.
4. **Atomic single-station update:** Add a targeted store method `UpdateStationShows(ctx, stationID, shows)` that updates `shows_json` and `updated_at_utc` for that station and emits `pg_notify('ontherecord_stations_changed', '')`, avoiding races with concurrent edits to other stations.

---

## Architecture & Runtime Placement

Respecting `ontherecord`'s split-role production deployment (`recorder`, `web`, `all`):

- **New package `internal/schedulesync`:**
  - `Fetch(ctx, source, prevSyncState)` — HTTP client with `If-None-Match` / `If-Modified-Since` (`304 Not Modified` fast path), size cap, JSON/YAML decoding, and validation.
  - `Merge(existing, incoming)` — applies override preservation and returns a structured `Diff` (`Added`, `Removed`, `Changed`, `Unchanged`).
  - `Syncer` — lightweight background loop (runs in `recorder` or `all` role, alongside `RetentionSweeper`) that checks stations with `schedule_source.url != ""` and `auto_apply: true` on their `sync_interval`.
- **HTTP API (`internal/web/settings.go`):**
  - `POST /api/settings/stations/{id}/schedule-sync` — on-demand fetch for a single station:
    - `?apply=false` (default): fetches, merges, and returns the `Diff` + proposed `shows` without saving (dry-run preview).
    - `?apply=true`: fetches, merges, persists via `UpdateStationShows`, updates `station_schedule_sync`, and triggers `onStationsReload`.
  - Include `schedule_sync` status (`last_synced_at_utc`, `last_error`) in `GET /api/settings` so `/settings` can display health at a glance.
- **Settings UI (`web/src/components/settings/`):**
  - Optional collapsible "Schedule Feed" section per station: `Feed URL`, `Auto-sync` toggle, `Sync interval`, last synced timestamp / error badge.
  - **"Preview Sync"** button showing a compact added/changed/removed diff with an **"Apply"** confirmation button.

---

## Non-Goals (Keeping It Minimal & Durable)

- **No built-in HTML/website scrapers** or broadcaster-specific adapters.
- **No headless browser / anti-bot workarounds.**
- **No date-specific EPG / one-off holiday override engine in v1:** `ontherecord`'s scheduler remains weekly-recurring (`days` + `start`/`end`). If an external repo publishes a seasonal or holiday week's grid daily, `auto_apply: true` with a 12–24h `sync_interval` naturally tracks it without complicating `internal/scheduler`.
- **No XMLTV / iCal / RadioDNS in v1:** Those can be added later as additional `format` parsers inside `internal/schedulesync` without changing the DB schema, API, or UI.

---

## Suggested Implementation Phases

1. **Phase 1 — Core contract & backend:** `ScheduleSource` config struct, migration `009_schedule_sync.sql`, `UpdateStationShows` + `station_schedule_sync` store methods, `internal/schedulesync` (`Fetch`, `Merge`, `Diff`, unit tests).
2. **Phase 2 — API & Settings UI:** `POST /api/settings/stations/{id}/schedule-sync` dry-run/apply endpoint and Settings UI fields + Preview & Apply diff modal/panel.
3. **Phase 3 — Background auto-sync & observability:** Periodic `Syncer` goroutine in `cmd/ontherecord/main.go` (respecting `recorder`/`all` role) + Prometheus counter/gauge metrics (`ontherecord_schedule_sync_total`, `ontherecord_schedule_sync_last_success_timestamp_seconds`).
