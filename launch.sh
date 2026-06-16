#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"

load_env_file() {
  local env_file="$1"
  if [[ -f "${env_file}" ]]; then
    set -a
    # shellcheck source=/dev/null
    source "${env_file}"
    set +a
  fi
}

if [[ -n "${CMUX_REMOTE_DESKTOP_ENV:-}" ]]; then
  load_env_file "${CMUX_REMOTE_DESKTOP_ENV}"
else
  load_env_file "${APP_DIR}/.env.local"
  load_env_file "${HOME}/.config/cmux-remote-desktop/env"
fi

PORT="${CMUX_VIEWER_PORT:-43991}"
HOST="${CMUX_VIEWER_HOST:-127.0.0.1}"
LOG_DIR="${HOME}/Library/Logs/cmux-remote-desktop"
LOG_FILE="${LOG_DIR}/viewer.log"
URL="http://${HOST}:${PORT}"

mkdir -p "${LOG_DIR}"

existing_pids="$(lsof -tiTCP:"${PORT}" -sTCP:LISTEN || true)"
if [[ -n "${existing_pids}" ]]; then
  kill ${existing_pids} 2>/dev/null || true
  sleep 0.3
fi

cd "${APP_DIR}"
nohup node server.js >>"${LOG_FILE}" 2>&1 &

open_viewer() {
  local browser
  for browser in \
    "/Applications/BrowserOS.app" \
    "/Applications/Google Chrome.app" \
    "/Applications/Chromium.app" \
    "/Applications/Brave Browser.app" \
    "/Applications/Microsoft Edge.app"
  do
    if [[ -d "${browser}" ]]; then
      open -na "${browser}" --args --app="${URL}"
      return
    fi
  done

  open "${URL}"
}

for _ in {1..40}; do
  if curl -fsS "${URL}/api/workspaces" >/dev/null 2>&1; then
    open_viewer
    exit 0
  fi
  sleep 0.25
done

open_viewer
exit 0
