#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CACHE_DIR="$ROOT_DIR/temp_cache"

echo "Stopping Portable AI Workstation (Jarvis)..."

for pf in "$CACHE_DIR/ui.pid" "$CACHE_DIR/llm.pid" "$CACHE_DIR/comfy.pid"; do
    if [ -f "$pf" ]; then
        pid="$(cat "$pf" 2>/dev/null || true)"
        [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
        rm -f "$pf"
    fi
done

pkill -f "$ROOT_DIR/scripts/run_mac" 2>/dev/null || true
pkill -f "uvicorn ui.server:app.*$ROOT_DIR" 2>/dev/null || true
pkill -f "$ROOT_DIR/bin/mac/llama-server" 2>/dev/null || true
pkill -f "$ROOT_DIR/comfyui/main.py" 2>/dev/null || true

sleep 1

pkill -9 -f "uvicorn ui.server:app.*$ROOT_DIR" 2>/dev/null || true
pkill -9 -f "$ROOT_DIR/bin/mac/llama-server" 2>/dev/null || true
pkill -9 -f "$ROOT_DIR/comfyui/main.py" 2>/dev/null || true

if [ -d "/Volumes/venv_mac" ]; then
    echo "Detaching /Volumes/venv_mac..."
    hdiutil detach "/Volumes/venv_mac" -quiet 2>/dev/null || true
fi

echo "Stopped cleanly. Safe to eject USB drive."
