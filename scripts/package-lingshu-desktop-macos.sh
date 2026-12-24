#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${DIST_DIR:-$ROOT_DIR/dist}"
APP_NAME="LingshuDesktop.app"
DESKTOP_DIR="$ROOT_DIR/backend/cmd/desktop"
WAILS_BUILD_APP="$DESKTOP_DIR/build/bin/$APP_NAME"
OUTPUT_APP="$DIST_DIR/$APP_NAME"
BUN_BIN="$ROOT_DIR/.tools/bun/bun"
WAILS_VERSION="v2.16.0"

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/lingshu-desktop-package.XXXXXX")"
cleanup() {
  rm -rf "$STAGE_DIR"
}
trap cleanup EXIT

export GOTOOLCHAIN=local
export PATH="$ROOT_DIR/.tools/bun:$PATH"

echo "[1/4] Building frontend with project-local bun..."
if [ ! -x "$BUN_BIN" ]; then
  (cd "$ROOT_DIR" && make bootstrap-bun)
fi
(
  cd "$ROOT_DIR/web"
  "$BUN_BIN" install --frozen-lockfile
  "$BUN_BIN" run build:desktop
)

resolve_prompt_templates_release_repo() {
  local raw=""
  if [ -n "${LINGSHU_PROMPT_TEMPLATES_RELEASE_REPO:-}" ]; then
    raw="$LINGSHU_PROMPT_TEMPLATES_RELEASE_REPO"
  else
    raw="$(git -C "$ROOT_DIR" remote get-url origin 2>/dev/null || true)"
  fi
  [ -z "$raw" ] && return 0

  # Trim trailing slashes and optional .git suffix before POSIX ERE matching (macOS bash 3.2 safe).
  raw="${raw%/}"
  raw="${raw%.git}"

  local slug=""
  if [[ "$raw" =~ ^https?://github\.com/([^/[:space:]]+)/([^/[:space:]]+)$ ]]; then
    slug="${BASH_REMATCH[1]}/${BASH_REMATCH[2]}"
  elif [[ "$raw" =~ ^git@github\.com:([^/[:space:]]+)/([^/[:space:]]+)$ ]]; then
    slug="${BASH_REMATCH[1]}/${BASH_REMATCH[2]}"
  elif [[ "$raw" =~ ^ssh://git@github\.com/([^/[:space:]]+)/([^/[:space:]]+)$ ]]; then
    slug="${BASH_REMATCH[1]}/${BASH_REMATCH[2]}"
  elif [[ "$raw" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
    slug="$raw"
  else
    return 0
  fi

  if [[ ! "$slug" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
    return 0
  fi

  local slug_lower
  slug_lower="$(printf '%s' "$slug" | tr '[:upper:]' '[:lower:]')"
  if [ "$slug_lower" = "glanderness/beeftv" ]; then
    echo "Skipping DefaultReleaseRepo ldflags injection: origin points to upstream BeefTV ($slug)." >&2
    return 0
  fi

  printf '%s' "$slug"
}

PROMPT_TEMPLATES_RELEASE_REPO="$(resolve_prompt_templates_release_repo)"
mkdir -p "$DESKTOP_DIR/build"
if [ -f "$ROOT_DIR/assets/app-icon.png" ]; then
  cp "$ROOT_DIR/assets/app-icon.png" "$DESKTOP_DIR/build/appicon.png"
fi
if [ -n "$PROMPT_TEMPLATES_RELEASE_REPO" ]; then
  echo "[2/4] Building $APP_NAME with Wails $WAILS_VERSION (DefaultReleaseRepo=$PROMPT_TEMPLATES_RELEASE_REPO)..."
  (
    cd "$DESKTOP_DIR"
    CGO_ENABLED=1 go run "github.com/wailsapp/wails/v2/cmd/wails@${WAILS_VERSION}" build -clean -trimpath \
      -ldflags "-X infinite-canvas/backend/internal/prompttemplates.DefaultReleaseRepo=$PROMPT_TEMPLATES_RELEASE_REPO"
  )
else
  echo "[2/4] Building $APP_NAME with Wails $WAILS_VERSION (DefaultReleaseRepo unset; no non-BeefTV origin remote)..."
  (
    cd "$DESKTOP_DIR"
    CGO_ENABLED=1 go run "github.com/wailsapp/wails/v2/cmd/wails@${WAILS_VERSION}" build -clean -trimpath
  )
fi
if [ ! -d "$WAILS_BUILD_APP" ]; then
  echo "ERROR: Expected Wails output bundle not found at $WAILS_BUILD_APP" >&2
  exit 1
fi

echo "[3/4] Copying legal notices and verifying bundle safety..."
rm -rf "$STAGE_DIR/$APP_NAME"
cp -R "$WAILS_BUILD_APP" "$STAGE_DIR/$APP_NAME"

RESOURCES_DIR="$STAGE_DIR/$APP_NAME/Contents/Resources"
mkdir -p "$RESOURCES_DIR"

for notice in LICENSE NOTICE THIRD_PARTY_NOTICES.md; do
  if [ ! -f "$ROOT_DIR/$notice" ]; then
    echo "ERROR: Required legal file missing: $ROOT_DIR/$notice" >&2
    exit 1
  fi
  cp "$ROOT_DIR/$notice" "$RESOURCES_DIR/$notice"
done

# Safety guards: strictly never ship embedded lingshu CLI binary, credential files, or prompt template packs inside the app bundle.
if [ -e "$STAGE_DIR/$APP_NAME/Contents/MacOS/lingshu" ]; then
  echo "ERROR: Embedded Contents/MacOS/lingshu binary detected inside app bundle! Aborting." >&2
  exit 1
fi
if find "$STAGE_DIR/$APP_NAME" \( -name 'providers.local.json' -o -name 'lingshu-providers.json' \) | grep -q .; then
  echo "ERROR: Provider credential file detected inside app bundle! Aborting." >&2
  exit 1
fi
if find "$STAGE_DIR/$APP_NAME" \( -name 'lingshu-prompt-templates-*.zip' -o -name 'prompt-templates-release.json' -o -path '*/prompt-templates/pack/*' \) | grep -q .; then
  echo "ERROR: Prompt template pack assets detected inside app bundle! Aborting." >&2
  exit 1
fi

echo "[4/4] Ad-hoc signing and verifying $APP_NAME..."
codesign --force --deep --sign - "$STAGE_DIR/$APP_NAME"
codesign --verify --deep --strict "$STAGE_DIR/$APP_NAME"

mkdir -p "$DIST_DIR"
rm -rf "$OUTPUT_APP"
mv "$STAGE_DIR/$APP_NAME" "$OUTPUT_APP"

echo "Packaging complete: $OUTPUT_APP"
