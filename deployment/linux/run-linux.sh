#!/usr/bin/env bash
# Bag-v2 launcher for Linux: starts the agent service (:8100) and the web
# app (:3002), opens the browser, and waits. Ctrl-C stops both.
set -uo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

if [ ! -d node_modules ] || [ ! -d .next ]; then
  echo "Bag-v2 is not built yet. Run deployment/linux/install-linux.sh first." >&2
  exit 1
fi

port_open() {
  (command -v nc >/dev/null 2>&1 && nc -z 127.0.0.1 "$1" >/dev/null 2>&1) || \
  (command -v timeout >/dev/null 2>&1 && timeout 1 bash -c "cat < /dev/null > /dev/tcp/127.0.0.1/$1" >/dev/null 2>&1)
}

AGENT_PID=""
WEB_PID=""
cleanup() {
  [ -n "$AGENT_PID" ] && kill "$AGENT_PID" 2>/dev/null || true
  [ -n "$WEB_PID" ] && kill "$WEB_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

if ! port_open 8100; then
  echo "Starting Bag-v2 agent service on :8100 ..."
  python3 agent/agent_service.py &
  AGENT_PID=$!
fi

echo "Starting Bag-v2 web app on http://127.0.0.1:3002 ..."
NODE_ENV=production npm start -- -p 3002 --hostname 127.0.0.1 &
WEB_PID=$!

sleep 3
if command -v xdg-open >/dev/null 2>&1; then
  xdg-open http://127.0.0.1:3002 >/dev/null 2>&1 || true
fi

wait $WEB_PID
