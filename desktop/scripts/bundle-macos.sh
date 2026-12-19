#!/usr/bin/env bash
# Assemble dist/OnTheRecord.app (and optionally dist/OnTheRecord.dmg) on macOS.
#
# Optional environment variables:
#   VERSION              App version string (defaults to git describe)
#   SKIP_WEB_BUILD=1     Reuse existing internal/web/dist assets
#   FFMPEG_BIN           Path to static ffmpeg binary to bundle into Resources/bin/
#   FFPROBE_BIN          Path to static ffprobe binary to bundle into Resources/bin/
#   POSTGRES_BUNDLE_DIR  Path to relocatable PostgreSQL 18 (+ pgvector) tree to bundle into Resources/postgres/
#   CREATE_DMG=1         Also package dist/OnTheRecord.dmg via hdiutil
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DESKTOP_DIR="${ROOT_DIR}/desktop"
DIST_DIR="${ROOT_DIR}/dist"
APP_DIR="${DIST_DIR}/OnTheRecord.app"

VERSION="${VERSION:-$(git -C "$ROOT_DIR" describe --tags --always --dirty 2>/dev/null || echo 0.1.0)}"
COMMIT="${COMMIT:-$(git -C "$ROOT_DIR" rev-parse --short HEAD 2>/dev/null || echo none)}"
DATE="${DATE:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
LDFLAGS="-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}"

mkdir -p "$DIST_DIR"

if [[ "${SKIP_WEB_BUILD:-0}" != "1" || ! -f "${ROOT_DIR}/internal/web/dist/index.html" ]]; then
  echo "==> Building Web Components SPA"
  (cd "${ROOT_DIR}/web" && npm ci && npm run build)
fi

echo "==> Building ontherecord backend binary"
(
  cd "$ROOT_DIR"
  CGO_ENABLED=0 go build -trimpath -ldflags "$LDFLAGS" -o "${DIST_DIR}/ontherecord" ./cmd/ontherecord
)

echo "==> Building Wails v3 desktop shell"
(
  cd "$DESKTOP_DIR"
  go build -tags production -trimpath -ldflags "$LDFLAGS" -o "${DIST_DIR}/ontherecord-desktop" .
)

echo "==> Assembling ${APP_DIR}"
rm -rf "$APP_DIR"
mkdir -p "${APP_DIR}/Contents/MacOS" "${APP_DIR}/Contents/Resources/bin"

cp "${DIST_DIR}/ontherecord-desktop" "${APP_DIR}/Contents/MacOS/ontherecord-desktop"
cp "${DIST_DIR}/ontherecord" "${APP_DIR}/Contents/Resources/bin/ontherecord"
chmod +x "${APP_DIR}/Contents/MacOS/ontherecord-desktop" "${APP_DIR}/Contents/Resources/bin/ontherecord"

if [[ -n "${FFMPEG_BIN:-}" ]]; then
  echo "==> Bundling ffmpeg from ${FFMPEG_BIN}"
  cp "$FFMPEG_BIN" "${APP_DIR}/Contents/Resources/bin/ffmpeg"
  chmod +x "${APP_DIR}/Contents/Resources/bin/ffmpeg"
fi

if [[ -n "${FFPROBE_BIN:-}" ]]; then
  echo "==> Bundling ffprobe from ${FFPROBE_BIN}"
  cp "$FFPROBE_BIN" "${APP_DIR}/Contents/Resources/bin/ffprobe"
  chmod +x "${APP_DIR}/Contents/Resources/bin/ffprobe"
fi

if [[ -n "${POSTGRES_BUNDLE_DIR:-}" ]]; then
  echo "==> Bundling PostgreSQL 18 tree from ${POSTGRES_BUNDLE_DIR}"
  mkdir -p "${APP_DIR}/Contents/Resources/postgres"
  cp -R "${POSTGRES_BUNDLE_DIR%/}/." "${APP_DIR}/Contents/Resources/postgres/"
fi

# Render Info.plist (CFBundleShortVersionString expects digits/dots; strip leading 'v' if present)
PLIST_VER="${VERSION#v}"
sed "s/__VERSION__/${PLIST_VER}/g" "${DESKTOP_DIR}/build/darwin/Info.plist" > "${APP_DIR}/Contents/Info.plist"

# Build AppIcon.icns from icon.png (try macOS iconutil, fallback to direct ICNS packing)
if command -v sips >/dev/null 2>&1; then
  ICONSET_DIR="$(mktemp -d)/AppIcon.iconset"
  mkdir -p "$ICONSET_DIR"
  SRC_ICON="${DESKTOP_DIR}/assets/icon.png"
  for sz in 16 32 128 256 512; do
    sips -s format png -z "$sz" "$sz" "$SRC_ICON" --out "${ICONSET_DIR}/icon_${sz}x${sz}.png" >/dev/null
    sz2=$((sz * 2))
    sips -s format png -z "$sz2" "$sz2" "$SRC_ICON" --out "${ICONSET_DIR}/icon_${sz}x${sz}@2x.png" >/dev/null
  done
  if ! iconutil -c icns "$ICONSET_DIR" -o "${APP_DIR}/Contents/Resources/AppIcon.icns" 2>/dev/null; then
    python3 - "$ICONSET_DIR" "${APP_DIR}/Contents/Resources/AppIcon.icns" <<'PY'
import os, struct, sys
iconset, out_path = sys.argv[1], sys.argv[2]
mapping = [
    (b"icp4", "icon_16x16.png"),
    (b"icp5", "icon_32x32.png"),
    (b"ic11", "icon_16x16@2x.png"),
    (b"ic12", "icon_32x32@2x.png"),
    (b"ic07", "icon_128x128.png"),
    (b"ic13", "icon_128x128@2x.png"),
    (b"ic08", "icon_256x256.png"),
    (b"ic14", "icon_256x256@2x.png"),
    (b"ic09", "icon_512x512.png"),
    (b"ic10", "icon_512x512@2x.png"),
]
chunks = []
for code, fname in mapping:
    with open(os.path.join(iconset, fname), "rb") as f:
        data = f.read()
    chunks.append(code + struct.pack(">I", len(data) + 8) + data)
body = b"".join(chunks)
with open(out_path, "wb") as f:
    f.write(b"icns" + struct.pack(">I", len(body) + 8) + body)
PY
  fi
  rm -rf "$(dirname "$ICONSET_DIR")"
fi

echo "==> Built ${APP_DIR}"

if [[ "${CREATE_DMG:-0}" == "1" ]]; then
  DMG_PATH="${DIST_DIR}/OnTheRecord.dmg"
  echo "==> Creating ${DMG_PATH}"
  rm -f "$DMG_PATH"
  STAGE_DIR="$(mktemp -d)"
  cp -R "$APP_DIR" "${STAGE_DIR}/OnTheRecord.app"
  ln -s /Applications "${STAGE_DIR}/Applications"
  hdiutil create -volname "OnTheRecord" -srcfolder "$STAGE_DIR" -ov -format UDZO "$DMG_PATH" >/dev/null
  rm -rf "$STAGE_DIR"
  echo "==> Created ${DMG_PATH}"
fi
