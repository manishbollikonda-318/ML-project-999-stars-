#!/bin/bash
set -e
cd "$(dirname "$0")/.."
ROOT_DIR="$(pwd)"

LAN_MODE=0
LLM_CHOICE=""
for arg in "$@"; do
    case "$arg" in
        --lan) LAN_MODE=1 ;;
        --vision) LLM_CHOICE="vision" ;;
        --text) LLM_CHOICE="text" ;;
    esac
done

export TMPDIR="$ROOT_DIR/temp_cache"
export TEMP="$ROOT_DIR/temp_cache"
export TMP="$ROOT_DIR/temp_cache"
export PIP_CACHE_DIR="$ROOT_DIR/temp_cache/pip_cache"
export UV_CACHE_DIR="$ROOT_DIR/temp_cache/uv_cache"
export HF_HOME="$ROOT_DIR/temp_cache/hf_home"
export PYTHONDONTWRITEBYTECODE=1
export NO_PROXY=127.0.0.1,localhost

mkdir -p "$TMPDIR" "$PIP_CACHE_DIR" "$UV_CACHE_DIR" "$HF_HOME" "$ROOT_DIR/outputs" "$ROOT_DIR/models/llm_vision"

if [ ! -d "$ROOT_DIR/venv_linux" ]; then
    echo "[ERROR] venv_linux not found. Run ./scripts/setup_linux.sh first."
    exit 1
fi

source "$ROOT_DIR/venv_linux/bin/activate"

LLM_PID=""
LLM_VISION_PID=""
COMFY_PID=""
UI_PID=""

cleanup() {
    echo ""
    echo "Shutting down Portable AI Stack..."
    [ -n "$UI_PID" ] && kill "$UI_PID" 2>/dev/null || true
    [ -n "$COMFY_PID" ] && kill "$COMFY_PID" 2>/dev/null || true
    [ -n "$LLM_VISION_PID" ] && kill "$LLM_VISION_PID" 2>/dev/null || true
    [ -n "$LLM_PID" ] && kill "$LLM_PID" 2>/dev/null || true
    wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

if [ -z "$LLM_CHOICE" ]; then
    LLM_CHOICE="$(python -c "import json; print(json.load(open('$ROOT_DIR/ui/ui_config.json')).get('llm_profile','vision'))" 2>/dev/null || echo "vision")"
fi

VISION_MODEL="$(find "$ROOT_DIR/models/llm_vision" -maxdepth 1 -name "*.gguf" ! -name "*mmproj*" ! -name "._*" | head -n 1)"
VISION_MMPROJ="$(find "$ROOT_DIR/models/llm_vision" -maxdepth 1 -name "*mmproj*.gguf" ! -name "._*" | head -n 1)"
TEXT_MODEL="$(find "$ROOT_DIR/models/llm" -maxdepth 1 -name "*.gguf" ! -name "*mmproj*" ! -name "._*" | head -n 1)"

LLM_MODEL=""
MMPROJ_ARG=()
if [ "$LLM_CHOICE" != "text" ] && [ -n "$VISION_MODEL" ] && [ -n "$VISION_MMPROJ" ]; then
    LLM_MODEL="$VISION_MODEL"
    MMPROJ_ARG=(--mmproj "$VISION_MMPROJ")
elif [ -n "$TEXT_MODEL" ]; then
    LLM_MODEL="$TEXT_MODEL"
elif [ -n "$VISION_MODEL" ]; then
    LLM_MODEL="$VISION_MODEL"
    [ -n "$VISION_MMPROJ" ] && MMPROJ_ARG=(--mmproj "$VISION_MMPROJ")
fi

# Persistent local cache ($HOME/.cache/PortableAI) with non-blocking background staging
HOT_CACHE_DIR="$HOME/.cache/PortableAI"
stage_to_hot_cache() {
    local src="$1"
    [ -z "$src" ] && return 0
    local base dst src_sz dst_sz free_kb
    base="$(basename "$src")"
    dst="$HOT_CACHE_DIR/$base"
    src_sz="$(stat -c%s "$src" 2>/dev/null || echo 0)"
    dst_sz="$(stat -c%s "$dst" 2>/dev/null || echo 0)"
    if [ "${src_sz:-0}" -gt 0 ] && [ "${src_sz:-0}" -eq "${dst_sz:-0}" ]; then
        echo "$dst"
        return 0
    fi
    free_kb="$(df -k "$HOME" 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
    if [ "${free_kb:-0}" -ge 6291456 ]; then
        (
            umask 077
            mkdir -p "$HOT_CACHE_DIR" 2>/dev/null || exit 0
            if [ ! -f "$dst.tmp" ]; then
                nice -n 15 cp -f "$src" "$dst.tmp" 2>/dev/null && mv -f "$dst.tmp" "$dst" 2>/dev/null || rm -f "$dst.tmp" 2>/dev/null || true
            fi
        ) </dev/null >/dev/null 2>&1 &
    fi
    echo "$src"
    return 0
}

if [ -x "$ROOT_DIR/bin/linux/llama-server" ]; then
    if [ -n "$TEXT_MODEL" ]; then
        TEXT_RUN_MODEL="$(stage_to_hot_cache "$TEXT_MODEL" || echo "$TEXT_MODEL")"
        [ -z "$TEXT_RUN_MODEL" ] && TEXT_RUN_MODEL="$TEXT_MODEL"
        echo "Starting Qwen3-8B on http://127.0.0.1:8080..."
        "$ROOT_DIR/bin/linux/llama-server" \
            -m "$TEXT_RUN_MODEL" \
            --host 127.0.0.1 \
            --port 8080 \
            -ngl 99 \
            -t 4 \
            -c 4096 \
            -b 2048 \
            -ub 2048 \
            -fa on \
            -ctk q8_0 \
            -ctv q8_0 \
            --reasoning-format deepseek \
            > "$ROOT_DIR/temp_cache/llama_server.log" 2>&1 &
        LLM_PID=$!
    fi
    if [ -n "$VISION_MODEL" ] && [ -n "$VISION_MMPROJ" ]; then
        VIS_RUN_MODEL="$(stage_to_hot_cache "$VISION_MODEL" || echo "$VISION_MODEL")"
        [ -z "$VIS_RUN_MODEL" ] && VIS_RUN_MODEL="$VISION_MODEL"
        VIS_RUN_MMPROJ="$(stage_to_hot_cache "$VISION_MMPROJ" || echo "$VISION_MMPROJ")"
        [ -z "$VIS_RUN_MMPROJ" ] && VIS_RUN_MMPROJ="$VISION_MMPROJ"
        echo "Starting Qwen3-VL-4B on http://127.0.0.1:8081..."
        "$ROOT_DIR/bin/linux/llama-server" \
            -m "$VIS_RUN_MODEL" \
            --mmproj "$VIS_RUN_MMPROJ" \
            --host 127.0.0.1 \
            --port 8081 \
            -ngl 99 \
            -t 4 \
            -c 4096 \
            -b 2048 \
            -ub 2048 \
            -fa on \
            -ctk q8_0 \
            -ctv q8_0 \
            --reasoning-format deepseek \
            > "$ROOT_DIR/temp_cache/llama_vision.log" 2>&1 &
        LLM_VISION_PID=$!
    fi
fi

if [ -f "$ROOT_DIR/comfyui/main.py" ]; then
    echo "Starting ComfyUI on http://127.0.0.1:8188..."
    python "$ROOT_DIR/comfyui/main.py" \
        --extra-model-paths-config "$ROOT_DIR/extra_model_paths.yaml" \
        --output-directory "$ROOT_DIR/outputs" \
        --disable-auto-launch \
        --listen 127.0.0.1 \
        --port 8188 \
        > "$ROOT_DIR/temp_cache/comfyui.log" 2>&1 &
    COMFY_PID=$!
fi

if [ "$LAN_MODE" -eq 1 ]; then
    UI_HOST="0.0.0.0"
    export PORTABLE_AI_LAN_MODE=1
    LOCAL_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo "<your-linux-ip>")"
else
    UI_HOST="127.0.0.1"
    export PORTABLE_AI_LAN_MODE=0
fi

python -m uvicorn ui.server:app --host "$UI_HOST" --port 8000 --app-dir "$ROOT_DIR" \
    > "$ROOT_DIR/temp_cache/ui_server.log" 2>&1 &
UI_PID=$!

sleep 2
if [ "$LAN_MODE" -eq 1 ]; then
    echo "Open LAN URL  : http://$LOCAL_IP:8000"
    echo "Local URL     : http://127.0.0.1:8000"
fi
xdg-open "http://localhost:8000" 2>/dev/null || true
echo "Portable AI Workstation running! Press Ctrl+C to stop."
wait "$UI_PID"
