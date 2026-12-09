#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
URL="http://127.0.0.1:8000"

# Hot-Attach: if :8000 daemon is already running, open UI in <0.05s
if curl -sf --noproxy "*" "$URL/api/system/status" >/dev/null 2>&1; then
    open "$URL"
    exit 0
fi

# Cold Detached Boot: start backend detached, wait up to 2s for :8000, then open UI immediately
PORTABLE_AI_NO_OPEN=1 nohup "$SCRIPT_DIR/run_mac_lan.command" >/tmp/portable_ai_boot.log 2>&1 </dev/null &

for _ in $(seq 1 20); do
    if curl -sf --noproxy "*" "$URL/api/system/status" >/dev/null 2>&1; then
        break
    fi
    sleep 0.1
done

open "$URL"
exit 0
