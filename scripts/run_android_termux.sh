#!/data/data/com.termux/files/usr/bin/bash
set -e

MOBILE_DIR="$HOME/ai_stack_mobile"
USE_FAST=0
for arg in "$@"; do
    case "$arg" in
        --fast) USE_FAST=1 ;;
    esac
done

if [ ! -d "$MOBILE_DIR/ui" ]; then
    echo "[ERROR] $MOBILE_DIR not initialized. Run setup_android_termux.sh first."
    exit 1
fi

export TMPDIR="$MOBILE_DIR/temp_cache"
export TEMP="$MOBILE_DIR/temp_cache"
export PYTHONDONTWRITEBYTECODE=1
export PORTABLE_AI_LAN_MODE=0
export NO_PROXY=127.0.0.1,localhost

mkdir -p "$TMPDIR" "$MOBILE_DIR/outputs" "$MOBILE_DIR/workflows"

# Find llama-server binary (Termux PATH or local build)
if command -v llama-server >/dev/null 2>&1; then
    LLAMA_BIN="$(command -v llama-server)"
elif [ -x "$MOBILE_DIR/bin/llama-server" ]; then
    LLAMA_BIN="$MOBILE_DIR/bin/llama-server"
else
    echo "[ERROR] llama-server not found. Re-run setup_android_termux.sh."
    exit 1
fi

# Pick model: --fast prefers 1.7B, default prefers 4B
LLM_MODEL=""
if [ "$USE_FAST" -eq 1 ]; then
    LLM_MODEL="$(find "$MOBILE_DIR/models/llm_mobile" -maxdepth 1 -name "*1.7B*.gguf" | head -n 1)"
fi
if [ -z "$LLM_MODEL" ]; then
    LLM_MODEL="$(find "$MOBILE_DIR/models/llm_mobile" -maxdepth 1 -name "*4B*.gguf" | head -n 1)"
fi
if [ -z "$LLM_MODEL" ]; then
    LLM_MODEL="$(find "$MOBILE_DIR/models/llm_mobile" -maxdepth 1 -name "*.gguf" | head -n 1)"
fi

if [ -z "$LLM_MODEL" ]; then
    echo "[ERROR] No .gguf model found in $MOBILE_DIR/models/llm_mobile/"
    exit 1
fi

LLM_PID=""
UI_PID=""
cleanup() {
    echo ""
    echo "Stopping Android AI Stack..."
    [ -n "$UI_PID" ] && kill "$UI_PID" 2>/dev/null || true
    [ -n "$LLM_PID" ] && kill "$LLM_PID" 2>/dev/null || true
    wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "Starting llama-server (Tensor G4 tuned: -t 4 -c 4096 --no-mmap)..."
echo "Model: $(basename "$LLM_MODEL")"
"$LLAMA_BIN" \
    -m "$LLM_MODEL" \
    --host 127.0.0.1 \
    --port 8080 \
    -t 4 \
    -c 4096 \
    --no-mmap \
    -fa on \
    -ctk q8_0 \
    -ctv q8_0 \
    > "$MOBILE_DIR/temp_cache/llama_server.log" 2>&1 &
LLM_PID=$!

echo "Starting Local Web UI on http://127.0.0.1:8000 ..."
python -m uvicorn ui.server:app --host 127.0.0.1 --port 8000 --app-dir "$MOBILE_DIR" \
    > "$MOBILE_DIR/temp_cache/ui_server.log" 2>&1 &
UI_PID=$!

sleep 2
if command -v termux-open-url >/dev/null 2>&1; then
    termux-open-url "http://127.0.0.1:8000" || true
fi

echo "Running! Open http://127.0.0.1:8000 in Chrome/Firefox on your Android device."
echo "Press Ctrl+C to stop."
wait "$UI_PID"
