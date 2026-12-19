# OnTheRecord Desktop (Wails v3)

Additive native desktop wrapper around the existing `ontherecord` Go server + embedded Web Components UI.

- **Zero changes** to root `go.mod`, `cmd/ontherecord`, `internal/`, `web/`, `Dockerfile`, or `compose*.yaml`.
- Supports **Local All-in-One Mode** (supervises bundled/local PostgreSQL 18 + `ontherecord serve` + `ffmpeg`/`ffprobe`, storing audio and config in the OS user data directory) and **Remote Server Mode** (native desktop client pointing to an existing `ontherecord` server).
- Minimizes to the **menu bar / system tray** when the window closes so scheduled recordings continue uninterrupted.

## Quick Start (Development)

```bash
# 1. Build the backend binary (includes embedded Web Components SPA)
make build

# 2. Build & run the Wails v3 desktop app
make desktop-run

# Or connect straight to a running server / live demo:
./dist/ontherecord-desktop --url https://ontherecord.cslecours.dev
```

### Testing Local Mode Against Docker Compose Postgres

If you don't have local PostgreSQL 18 binaries bundled yet, you can point Local Mode directly at the Compose database:

```bash
docker compose up -d database
DATABASE_URL="postgres://ontherecord:ontherecord@127.0.0.1:5432/ontherecord?sslmode=disable" \
  ./dist/ontherecord-desktop
```

## Bundling `OnTheRecord.app` on macOS

```bash
# Basic bundle (uses local PATH ffmpeg/postgres or remote/DSN mode):
make desktop-app-macos

# Fully self-contained bundle with static ffmpeg/ffprobe + relocatable PostgreSQL 18 (+ pgvector):
FFMPEG_BIN=/path/to/static/ffmpeg \
FFPROBE_BIN=/path/to/static/ffprobe \
POSTGRES_BUNDLE_DIR=/path/to/relocatable/postgres18 \
CREATE_DMG=1 \
  ./desktop/scripts/bundle-macos.sh
```

Bundled layout inside `OnTheRecord.app`:

```text
OnTheRecord.app/Contents/
├── Info.plist
├── MacOS/
│   └── ontherecord-desktop       # Wails v3 native shell
└── Resources/
    ├── AppIcon.icns
    ├── bin/
    │   ├── ontherecord           # Embedded SPA + Go backend
    │   ├── ffmpeg                # Optional static binary
    │   └── ffprobe               # Optional static binary
    └── postgres/                 # Optional relocatable PG 18 + pgvector tree
        ├── bin/{postgres,initdb,pg_ctl,createdb}
        ├── lib/{*.dylib,postgresql/vector.so,...}
        └── share/postgresql/extension/vector*
```

## Code Signing & Apple Notarization (macOS)

`desktop/scripts/sign-notarize-macos.sh` performs inside-out Hardened Runtime signing (`*.dylib`/`*.so` → nested Mach-O binaries → `OnTheRecord.app` → `OnTheRecord.dmg`) and submits to `xcrun notarytool`:

```bash
APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)" \
APPLE_API_KEY_PATH=./AuthKey_XXXX.p8 \
APPLE_API_KEY_ID=XXXX \
APPLE_API_ISSUER=00000000-0000-0000-0000-000000000000 \
NOTARIZE=1 \
  ./desktop/scripts/sign-notarize-macos.sh dist/OnTheRecord.app
```

> **Note:** Build bundled PostgreSQL with `--without-llvm` and relocatable `@loader_path` rpaths (not raw Homebrew `/opt/homebrew/...` links) so Hardened Runtime + `dlopen()` of `vector.so` passes Apple notarization without extra entitlements.
