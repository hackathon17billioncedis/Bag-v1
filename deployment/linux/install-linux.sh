#!/usr/bin/env bash
# Bag-v2 for Linux — installer
# Downloads the Bag-v2 v2.0.3 release source, builds the web app, and
# installs a desktop launcher. Requires: node >= 18, npm, python3, curl, tar.
set -euo pipefail

VERSION="2.0.3"
REPO="hackathon17billioncedis/Bag-v1"
APP_DIR="${BAGV2_HOME:-$HOME/.local/share/Bag-v2}"
SRC_URL="https://github.com/${REPO}/archive/refs/tags/v${VERSION}.tar.gz"

for cmd in node npm python3 curl tar; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Missing required tool: $cmd" >&2
    echo "Install it first, e.g. on Debian/Ubuntu: sudo apt install nodejs npm python3 curl" >&2
    exit 1
  fi
done

NODE_MAJOR=$(node -v | sed 's/^v//' | cut -d. -f1)
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node >= 18 is required (found $(node -v))." >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Downloading Bag-v2 v${VERSION} source..."
curl -fL "$SRC_URL" -o "$TMP/bag-v2.tar.gz"
tar -xzf "$TMP/bag-v2.tar.gz" -C "$TMP"

SRC_DIR="$(find "$TMP" -maxdepth 1 -type d -name 'Bag-v1-*' | head -n1)"
if [ -z "$SRC_DIR" ]; then
  echo "Could not find extracted source directory." >&2
  exit 1
fi

if [ -d "$APP_DIR" ]; then
  BACKUP="${APP_DIR}.bak-$(date +%Y%m%d%H%M%S)"
  echo "Existing install found - moving it to $BACKUP"
  mv "$APP_DIR" "$BACKUP"
fi

mkdir -p "$(dirname "$APP_DIR")"
cp -a "$SRC_DIR" "$APP_DIR"

# Launcher scripts shipped with this bundle, if present alongside this file.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
for f in run-linux.sh Bag-v2.desktop; do
  if [ -f "$SCRIPT_DIR/$f" ]; then
    cp "$SCRIPT_DIR/$f" "$APP_DIR/$f"
  fi
done
# Also support running from deployment/linux/ inside the extracted source.
if [ -f "$APP_DIR/deployment/linux/run-linux.sh" ]; then
  cp "$APP_DIR/deployment/linux/run-linux.sh" "$APP_DIR/run-linux.sh"
fi
chmod +x "$APP_DIR/run-linux.sh" 2>/dev/null || true

echo "Installing web dependencies and building (this takes a few minutes)..."
cd "$APP_DIR"
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi
npm run build

if [ ! -f .env ]; then
  if [ -f .env.example ]; then
    cp .env.example .env
    echo ""
    echo "Created $APP_DIR/.env from .env.example"
    echo "Edit it before first run: set DATABASE_URL (Neon), AUTH_SECRET,"
    echo "APP_NAME=Bag-v2, and your provider keys (OPENROUTER_API_KEY / NVIDIA_API_KEY / RESEND_API_KEY)."
  fi
fi

# Desktop entry
DESKTOP_DIR="$HOME/.local/share/applications"
mkdir -p "$DESKTOP_DIR" "$HOME/.local/share/icons/hicolor/256x256/apps"
if [ -f "$APP_DIR/public/Bag-v2.png" ]; then
  cp "$APP_DIR/public/Bag-v2.png" "$HOME/.local/share/icons/hicolor/256x256/apps/bag-v2.png"
fi
cat > "$DESKTOP_DIR/Bag-v2.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Bag-v2
GenericName=AI Assistant
Comment=Bag-v2 - Chat + local Agent mode
Exec=$APP_DIR/run-linux.sh
Icon=bag-v2
Terminal=false
Categories=Network;Chat;Utility;
StartupNotify=true
EOF
chmod +x "$DESKTOP_DIR/Bag-v2.desktop"

echo ""
echo "Bag-v2 installed at $APP_DIR"
echo "Launch it from your applications menu (Bag-v2), or run:"
echo "  $APP_DIR/run-linux.sh"
echo "Then open http://127.0.0.1:3002"
