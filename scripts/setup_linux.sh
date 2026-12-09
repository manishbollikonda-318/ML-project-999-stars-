#!/bin/bash
set -e
cd "$(dirname "$0")/.."
ROOT_DIR="$(pwd)"

export TMPDIR="$ROOT_DIR/temp_cache"
export TEMP="$ROOT_DIR/temp_cache"
export TMP="$ROOT_DIR/temp_cache"
export PIP_CACHE_DIR="$ROOT_DIR/temp_cache/pip_cache"
export UV_CACHE_DIR="$ROOT_DIR/temp_cache/uv_cache"
export HF_HOME="$ROOT_DIR/temp_cache/hf_home"

mkdir -p "$TMPDIR" "$PIP_CACHE_DIR" "$UV_CACHE_DIR" "$HF_HOME" "$ROOT_DIR/outputs" "$ROOT_DIR/logs" "$ROOT_DIR/models/llm" "$ROOT_DIR/models/llm_vision" "$ROOT_DIR/bin/linux"

echo "=== Portable AI Stack: Linux Bootstrap ==="
if [ ! -d "$ROOT_DIR/venv_linux" ]; then
    python3 -m venv --copies "$ROOT_DIR/venv_linux"
fi

source "$ROOT_DIR/venv_linux/bin/activate"

if command -v uv >/dev/null 2>&1; then
    uv pip install --no-cache --link-mode=copy --python "$ROOT_DIR/venv_linux/bin/python" \
        torch torchvision torchaudio \
        -r "$ROOT_DIR/comfyui/requirements.txt" \
        -r "$ROOT_DIR/comfyui/custom_nodes/ComfyUI-Manager/requirements.txt" \
        -r "$ROOT_DIR/comfyui/custom_nodes/ComfyUI-GGUF/requirements.txt" \
        fastapi "uvicorn[standard]" httpx pydantic
else
    pip install --no-cache-dir --upgrade pip
    pip install --no-cache-dir \
        torch torchvision torchaudio \
        -r "$ROOT_DIR/comfyui/requirements.txt" \
        -r "$ROOT_DIR/comfyui/custom_nodes/ComfyUI-Manager/requirements.txt" \
        -r "$ROOT_DIR/comfyui/custom_nodes/ComfyUI-GGUF/requirements.txt" \
        fastapi "uvicorn[standard]" httpx pydantic
fi

rm -rf "$ROOT_DIR/temp_cache/"*
echo "=== Linux setup complete! Run ./scripts/run_linux.sh to launch. ==="
