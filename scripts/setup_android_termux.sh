#!/data/data/com.termux/files/usr/bin/bash
set -e

echo "=== Portable AI Stack: Android Termux Setup (ARM64) ==="

MOBILE_DIR="$HOME/ai_stack_mobile"
mkdir -p "$MOBILE_DIR/bin" "$MOBILE_DIR/models/llm_mobile" "$MOBILE_DIR/temp_cache" "$MOBILE_DIR/outputs" "$MOBILE_DIR/workflows"

# 1. Locate mounted USB OTG ai_stack directory
USB_ROOT="${1:-}"
if [ -z "$USB_ROOT" ]; then
    SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
    CANDIDATE="$(cd "$SCRIPT_DIR/.." && pwd)"
    if [ -d "$CANDIDATE/models/llm_mobile" ] && [ -d "$CANDIDATE/ui" ]; then
        USB_ROOT="$CANDIDATE"
    fi
fi

if [ -z "$USB_ROOT" ]; then
    for p in \
        "$HOME/storage/external-1/ai_stack" \
        /storage/*/ai_stack \
        /mnt/media_rw/*/ai_stack; do
        if [ -d "$p/ui" ]; then
            USB_ROOT="$p"
            break
        fi
    done
fi

if [ -z "$USB_ROOT" ] || [ ! -d "$USB_ROOT/ui" ]; then
    echo "[INFO] Could not auto-detect USB OTG ai_stack folder."
    echo "       If you haven't granted storage access yet, run: termux-setup-storage"
    echo "       Or pass the path explicitly: bash setup_android_termux.sh /storage/<UUID>/ai_stack"
    exit 1
fi

echo "[OK] Found USB OTG ai_stack at: $USB_ROOT"

# 2. Install Termux system packages & llama-server
pkg update -y
pkg install -y python git clang cmake make ninja

if ! command -v llama-server >/dev/null 2>&1; then
    pkg install -y llama-cpp || true
fi

if ! command -v llama-server >/dev/null 2>&1 && [ ! -x "$MOBILE_DIR/bin/llama-server" ]; then
    echo "Building llama-server inside Termux (one-time)..."
    rm -rf "$HOME/llama_cpp_build"
    git clone --depth 1 https://github.com/ggml-org/llama.cpp.git "$HOME/llama_cpp_build"
    cmake -S "$HOME/llama_cpp_build" -B "$HOME/llama_cpp_build/build" \
        -DCMAKE_BUILD_TYPE=Release \
        -DLLAMA_CURL=OFF \
        -DGGML_OPENMP=OFF
    cmake --build "$HOME/llama_cpp_build/build" --target llama-server -j 4
    cp "$HOME/llama_cpp_build/build/bin/llama-server" "$MOBILE_DIR/bin/llama-server"
    chmod +x "$MOBILE_DIR/bin/llama-server"
    rm -rf "$HOME/llama_cpp_build"
fi

# 3. Install lightweight Python UI dependencies in Termux
pip install --no-cache-dir --upgrade pip
pip install --no-cache-dir fastapi uvicorn httpx aiofiles pyyaml pydantic

# 4. Copy ./ui and ./models/llm_mobile into Termux internal storage (bypasses Android exFAT noexec/mmap limits)
echo "Copying ./ui into $MOBILE_DIR/ui ..."
rm -rf "$MOBILE_DIR/ui"
cp -r "$USB_ROOT/ui" "$MOBILE_DIR/ui"
mkdir -p "$MOBILE_DIR/ui/history"

echo "Copying mobile GGUF models into $MOBILE_DIR/models/llm_mobile ..."
if ls "$USB_ROOT/models/llm_mobile/"*.gguf >/dev/null 2>&1; then
    cp -f "$USB_ROOT/models/llm_mobile/"*.gguf "$MOBILE_DIR/models/llm_mobile/"
else
    echo "[WARN] No .gguf files found in $USB_ROOT/models/llm_mobile/ yet."
    echo "       Run: python3 scripts/download_models.py --profile mobile on Mac/PC first."
fi

cp -f "$USB_ROOT/scripts/run_android_termux.sh" "$MOBILE_DIR/run_android_termux.sh"
chmod +x "$MOBILE_DIR/run_android_termux.sh"

echo ""
echo "=== Android Termux Setup Complete! ==="
echo "Launch anytime (even with USB unplugged) via:"
echo "  bash ~/ai_stack_mobile/run_android_termux.sh"
echo "  bash ~/ai_stack_mobile/run_android_termux.sh --fast   # uses Qwen3-1.7B if present"
