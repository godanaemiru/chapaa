#!/usr/bin/env bash
set -euo pipefail

port="${IN_PORT:-8080}"
tmp="${RUNNER_TEMP:-/tmp}"
log="$tmp/mobisim.log"
bin="${MOBISIM_BIN:-mobisim}"

export PORT="$port"
set_if() {
  if [ -n "${2:-}" ]; then export "$1=$2"; fi
}
set_if MOBISIM_DB "${IN_DB:-}"
set_if MOBISIM_CALLBACK_DELAY_MS "${IN_CALLBACK_DELAY_MS:-}"
set_if MOBISIM_DELAYED_CALLBACK_MS "${IN_DELAYED_CALLBACK_MS:-}"
set_if MOBISIM_REWRITE_LOCALHOST_TO "${IN_REWRITE_LOCALHOST_TO:-}"
set_if MOBISIM_CHAOS_HTTP_ERROR_RATE "${IN_CHAOS_HTTP_ERROR_RATE:-}"
set_if MOBISIM_CHAOS_OUTCOME_FAILURE_RATE "${IN_CHAOS_OUTCOME_FAILURE_RATE:-}"
set_if MOBISIM_CHAOS_LATENCY_MS "${IN_CHAOS_LATENCY_MS:-}"
set_if MOBISIM_CHAOS_CALLBACK_JITTER_MS "${IN_CHAOS_CALLBACK_JITTER_MS:-}"
set_if MOBISIM_CHAOS_SEED "${IN_CHAOS_SEED:-}"
set_if MOBISIM_RETRY_MAX_ATTEMPTS "${IN_RETRY_MAX_ATTEMPTS:-}"
set_if MOBISIM_RETRY_BASE_DELAY_MS "${IN_RETRY_BASE_DELAY_MS:-}"
set_if MOBISIM_RETRY_FACTOR "${IN_RETRY_FACTOR:-}"

url="http://127.0.0.1:$port"

if curl -fsS -o /dev/null --max-time 2 "$url/__mobisim/transactions" 2>/dev/null; then
  echo "::error::a mobisim instance is already listening on port $port"
  exit 1
fi

# shellcheck disable=SC2086
nohup $bin > "$log" 2>&1 &
pid=$!
echo "$pid" > "$tmp/mobisim.pid"

deadline=$((SECONDS + ${IN_WAIT_TIMEOUT:-30}))
until curl -fsS -o /dev/null "$url/__mobisim/transactions" 2>/dev/null; do
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "::error::mobisim exited before it became ready"
    cat "$log"
    exit 1
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "::error::mobisim did not become ready within ${IN_WAIT_TIMEOUT:-30}s"
    cat "$log"
    exit 1
  fi
  sleep 0.5
done

echo "mobisim is ready at $url (log: $log)"
echo "url=$url" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "log-file=$log" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "MOBISIM_URL=$url" >> "${GITHUB_ENV:-/dev/null}"
