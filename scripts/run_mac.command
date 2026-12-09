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
export PYTORCH_MPS_HIGH_WATERMARK_RATIO=0.0
export PYTHONDONTWRITEBYTECODE=1
export NO_PROXY=127.0.0.1,localhost

mkdir -p "$TMPDIR" "$PIP_CACHE_DIR" "$UV_CACHE_DIR" "$HF_HOME" "$ROOT_DIR/outputs" "$ROOT_DIR/models/llm_vision"

VENV_ATTACHED_BY_SCRIPT=0
LLM_PID=""
WATCHER_PID=""
UI_PID=""

cleanup() {
    echo ""
    echo "Shutting down Portable AI Stack..."
    [ -n "$WATCHER_PID" ] && kill "$WATCHER_PID" 2>/dev/null || true
    if [ -f "$ROOT_DIR/temp_cache/comfy.pid" ]; then
        CPID="$(cat "$ROOT_DIR/temp_cache/comfy.pid" 2>/dev/null || true)"
        [ -n "$CPID" ] && kill "$CPID" 2>/dev/null || true
        rm -f "$ROOT_DIR/temp_cache/comfy.pid"
    fi
    [ -n "$UI_PID" ] && kill "$UI_PID" 2>/dev/null || true
    [ -n "$LLM_PID" ] && kill "$LLM_PID" 2>/dev/null || true
    rm -f "$ROOT_DIR/temp_cache/ui.pid" "$ROOT_DIR/temp_cache/llm.pid"
    wait 2>/dev/null || true
    if [ "$VENV_ATTACHED_BY_SCRIPT" -eq 1 ] && [ -d "/Volumes/venv_mac" ]; then
        hdiutil detach "/Volumes/venv_mac" -quiet 2>/dev/null || true
    fi
}
trap cleanup EXIT INT TERM

# Step 1: Mount venv_mac.dmg ONLY if not already mounted
if [ -x "$ROOT_DIR/venv_mac/bin/python" ]; then
    VENV_PATH="$ROOT_DIR/venv_mac"
elif [ -f "$ROOT_DIR/venv_mac.dmg" ]; then
    if [ ! -x "/Volumes/venv_mac/bin/python" ]; then
        echo "Mounting portable venv_mac.dmg..."
        hdiutil attach -nobrowse -readonly "$ROOT_DIR/venv_mac.dmg" >/dev/null
        VENV_ATTACHED_BY_SCRIPT=1
    fi
    VENV_PATH="/Volumes/venv_mac"
else
    echo "[ERROR] Neither venv_mac/ nor venv_mac.dmg found in $ROOT_DIR"
    exit 1
fi

source "$VENV_PATH/bin/activate"

# Step 2: Launch UI & Jarvis backend FIRST (:8000) so UI + Layer-1 tools are live in ~0.3s
if [ "$LAN_MODE" -eq 1 ]; then
    UI_HOST="0.0.0.0"
    export PORTABLE_AI_LAN_MODE=1
    LOCAL_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "<your-mac-ip>")"
else
    UI_HOST="127.0.0.1"
    export PORTABLE_AI_LAN_MODE=0
fi

echo "Starting Portable AI & Jarvis UI on http://$UI_HOST:8000..."
python -m uvicorn ui.server:app --host "$UI_HOST" --port 8000 --app-dir "$ROOT_DIR" \
    > "$ROOT_DIR/temp_cache/ui_server.log" 2>&1 &
UI_PID=$!
echo "$UI_PID" > "$ROOT_DIR/temp_cache/ui.pid"

for _ in $(seq 1 30); do
    if curl -sf --noproxy "*" "http://127.0.0.1:8000/api/system/status" >/dev/null 2>&1; then
        break
    fi
    sleep 0.1
done

if [ "${PORTABLE_AI_NO_OPEN:-0}" -ne 1 ]; then
    open "http://127.0.0.1:8000" 2>/dev/null || true
fi

if [ "$LAN_MODE" -eq 1 ]; then
    echo ""
    echo "============================================================"
    echo "  Portable AI Workstation — Open LAN / Phone Mode Active"
    echo "  Open LAN URL  : http://$LOCAL_IP:8000"
    echo "  Local Mac URL : http://127.0.0.1:8000"
    echo "  (llama-server :8080 & ComfyUI :8188 stay bound to 127.0.0.1)"
    echo "============================================================"
    echo ""
fi

# Step 3: Persistent NVMe Cache ($HOME/Library/Caches/PortableAI) + Async Non-Blocking Staging
HOT_CACHE_DIR="$HOME/Library/Caches/PortableAI"
resolve_nvme_or_stage_bg() {
    local src="$1"
    [ -z "$src" ] && return 0
    local base dst src_sz dst_sz free_kb
    base="$(basename "$src")"
    dst="$HOT_CACHE_DIR/$base"
    src_sz="$(stat -f%z "$src" 2>/dev/null || echo 0)"
    dst_sz="$(stat -f%z "$dst" 2>/dev/null || echo 0)"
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

# Default startup model is lightweight Qwen3-VL-4B (~2.7 GB) unless --text is explicitly requested
VISION_MODEL="$(find "$ROOT_DIR/models/llm_vision" -maxdepth 1 -name "*.gguf" ! -name "*mmproj*" ! -name "._*" | head -n 1)"
VISION_MMPROJ="$(find "$ROOT_DIR/models/llm_vision" -maxdepth 1 -name "*mmproj*.gguf" ! -name "._*" | head -n 1)"
TEXT_MODEL="$(find "$ROOT_DIR/models/llm" -maxdepth 1 -name "*.gguf" ! -name "*mmproj*" ! -name "._*" | head -n 1)"

LLM_MODEL=""
MMPROJ_ARG=()
if [ "$LLM_CHOICE" = "text" ] && [ -n "$TEXT_MODEL" ]; then
    LLM_MODEL="$TEXT_MODEL"
elif [ -n "$VISION_MODEL" ] && [ -n "$VISION_MMPROJ" ]; then
    LLM_MODEL="$VISION_MODEL"
    MMPROJ_ARG=(--mmproj "$VISION_MMPROJ")
elif [ -n "$TEXT_MODEL" ]; then
    LLM_MODEL="$TEXT_MODEL"
elif [ -n "$VISION_MODEL" ]; then
    LLM_MODEL="$VISION_MODEL"
    [ -n "$VISION_MMPROJ" ] && MMPROJ_ARG=(--mmproj "$VISION_MMPROJ")
fi

if [ -x "$ROOT_DIR/bin/mac/llama-server" ] && [ -n "$LLM_MODEL" ]; then
    LLM_RUN_MODEL="$(resolve_nvme_or_stage_bg "$LLM_MODEL")"
    [ -z "$LLM_RUN_MODEL" ] && LLM_RUN_MODEL="$LLM_MODEL"
    if [ ${#MMPROJ_ARG[@]} -gt 0 ] && [ -n "$VISION_MMPROJ" ]; then
        RUN_MMPROJ="$(resolve_nvme_or_stage_bg "$VISION_MMPROJ")"
        [ -z "$RUN_MMPROJ" ] && RUN_MMPROJ="$VISION_MMPROJ"
        MMPROJ_ARG=(--mmproj "$RUN_MMPROJ")
    fi
    echo "Starting llama-server on http://127.0.0.1:8080 with $(basename "$LLM_RUN_MODEL")..."
    "$ROOT_DIR/bin/mac/llama-server" \
        -m "$LLM_RUN_MODEL" \
        "${MMPROJ_ARG[@]}" \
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
    echo "$LLM_PID" > "$ROOT_DIR/temp_cache/llm.pid"
else
    echo "[INFO] No .gguf model found in ./models/llm_vision/ or ./models/llm/ — skipping llama-server."
fi

# Step 4: Wait silently until :8080/health returns 200, then launch ComfyUI (:8188) to avoid USB contention
if [ -f "$ROOT_DIR/comfyui/main.py" ]; then
    (
        if [ -n "$LLM_PID" ]; then
            for _ in $(seq 1 240); do
                kill -0 "$LLM_PID" 2>/dev/null || break
                if curl -sf --noproxy "*" "http://127.0.0.1:8080/health" 2>/dev/null | grep -q '"ok"'; then
                    break
                fi
                sleep 1
            done
        fi
        python "$ROOT_DIR/comfyui/main.py" \
            --extra-model-paths-config "$ROOT_DIR/extra_model_paths.yaml" \
            --output-directory "$ROOT_DIR/outputs" \
            --disable-auto-launch \
            --force-fp16 \
            --listen 127.0.0.1 \
            --port 8188 \
            > "$ROOT_DIR/temp_cache/comfyui.log" 2>&1 &
        echo "$!" > "$ROOT_DIR/temp_cache/comfy.pid"
    ) </dev/null >/dev/null 2>&1 &
    WATCHER_PID=$!
fi

echo "Portable AI Workstation running! Press Ctrl+C (or run Stop_Jarvis.command) to stop cleanly."
wait "$UI_PID"
