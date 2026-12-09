#!/usr/bin/env bash
# Launch four single-core-concurrency workers behind the OS kernel's accept
# queue. Each worker holds a full in-memory index, so no request ever crosses a
# process boundary.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${PORT:-8600}"
WORKERS="${WORKERS:-4}"
export PORT WORKERS
exec node server.js
