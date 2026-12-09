#!/usr/bin/env bash
# One-shot end-to-end gate: fixtures, unit/invariant tests, a live service on a
# free port, fixture replay verification, the UI harness, then the load test.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${CHECK_PORT:-8631}"
BENCH_PORT="${BENCH_PORT:-8632}"

echo "== generate fixtures and run invariants =="
node tools/make-fixtures.js
node test/run.js

echo "== start service on $PORT =="
PORT="$PORT" node server.js > /tmp/search-check.log 2>&1 &
SVC=$!
trap 'kill "$SVC" 2>/dev/null || true' EXIT
for _ in $(seq 1 40); do
  if curl -sf "http://127.0.0.1:$PORT/healthz" >/dev/null; then break; fi
  sleep 0.25
done

echo "== replay the 40 fixed queries =="
curl -sf "http://127.0.0.1:$PORT/api/fixtures/verify" | tee /tmp/verify.json
echo

echo "== UI harness =="
node test/ui-harness.js "http://127.0.0.1:$PORT"

echo "== load: 4 workers, 50 qps, p99 <= 240 ms =="
node bench/load.js --seconds=20 --port="$BENCH_PORT"
