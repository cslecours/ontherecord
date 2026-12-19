#!/usr/bin/env bash
# Inside-out macOS code signing and Apple notarization for dist/OnTheRecord.app.
#
# Required env vars:
#   APPLE_SIGNING_IDENTITY   e.g. "Developer ID Application: Your Name (TEAMID)"
#
# Optional env vars for notarization (App Store Connect API key — recommended for CI):
#   APPLE_API_KEY_PATH       Path to AuthKey_XXXX.p8
#   APPLE_API_KEY_ID         Key ID
#   APPLE_API_ISSUER         Issuer UUID
#   NOTARIZE=1               Run notarytool submit + stapler staple
#   DMG_PATH                 Path to DMG to create/sign/notarize (default: dist/OnTheRecord.dmg)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP_DIR="${1:-${ROOT_DIR}/dist/OnTheRecord.app}"
DMG_PATH="${DMG_PATH:-${ROOT_DIR}/dist/OnTheRecord.dmg}"
SIGN_ID="${APPLE_SIGNING_IDENTITY:?Set APPLE_SIGNING_IDENTITY (e.g. 'Developer ID Application: ...')}"

if [[ ! -d "$APP_DIR" ]]; then
  echo "App bundle not found: $APP_DIR" >&2
  exit 1
fi

sign_item() {
  codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$1"
}

echo "==> 1/4 Signing nested shared libraries (.dylib / .so)"
while IFS= read -r -d '' lib; do
  sign_item "$lib"
done < <(find "${APP_DIR}/Contents/Resources" -type f \( -name '*.dylib' -o -name '*.so' \) -print0 2>/dev/null || true)

echo "==> 2/4 Signing nested Mach-O executables (ontherecord, ffmpeg, ffprobe, postgres/*)"
while IFS= read -r -d '' bin; do
  if file "$bin" | grep -q 'Mach-O'; then
    sign_item "$bin"
  fi
done < <(find "${APP_DIR}/Contents/Resources" -type f -perm +111 -print0 2>/dev/null || true)

echo "==> 3/4 Signing main app bundle ${APP_DIR}"
sign_item "$APP_DIR"

echo "==> Verifying bundle signature"
codesign --verify --deep --strict --verbose=2 "$APP_DIR"

if [[ "${NOTARIZE:-0}" == "1" ]]; then
  : "${APPLE_API_KEY_PATH:?Set APPLE_API_KEY_PATH when NOTARIZE=1}"
  : "${APPLE_API_KEY_ID:?Set APPLE_API_KEY_ID when NOTARIZE=1}"
  : "${APPLE_API_ISSUER:?Set APPLE_API_ISSUER when NOTARIZE=1}"

  echo "==> 4/4 Packaging, signing, notarizing, and stapling ${DMG_PATH}"
  rm -f "$DMG_PATH"
  STAGE_DIR="$(mktemp -d)"
  cp -R "$APP_DIR" "${STAGE_DIR}/OnTheRecord.app"
  ln -s /Applications "${STAGE_DIR}/Applications"
  hdiutil create -volname "OnTheRecord" -srcfolder "$STAGE_DIR" -ov -format UDZO "$DMG_PATH" >/dev/null
  rm -rf "$STAGE_DIR"

  codesign --force --timestamp --sign "$SIGN_ID" "$DMG_PATH"
  xcrun notarytool submit "$DMG_PATH" \
    --key "$APPLE_API_KEY_PATH" \
    --key-id "$APPLE_API_KEY_ID" \
    --issuer "$APPLE_API_ISSUER" \
    --wait

  xcrun stapler staple "$DMG_PATH"
  xcrun stapler validate "$DMG_PATH"
  spctl -a -vvv -t install "$DMG_PATH" || true
  echo "==> Signed and notarized ${DMG_PATH}"
fi
