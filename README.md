# Portable Cross-Platform Offline AI Workstation & Jarvis Agent

A self-contained, 100% offline, plug-and-play AI workstation engineered to run directly from a portable USB drive across **macOS (Apple Silicon / Metal)**, **Windows (CUDA / CPU)**, **Linux**, and **Android (Termux)**—with zero personal data written to host storage.

---

## Key Features

- **ChatGPT-Grade Responsive Web UI (`./ui/static`)**:
  - Adapts cleanly across phones (`100dvh`, slide-over drawer, mobile bottom composer), tablets, laptops, and large monitors/TVs.
  - Dark & Light theme, inline **Edit & Regenerate** for sent messages, Markdown with offline zero-dependency syntax highlighting + verbatim **Copy code**, and `Ctrl/Cmd` shortcuts.
- **Vision, Live Screen Share & Audio/Video Context**:
  - Seamless `Qwen3-VL-4B` (Vision & Screen) and `Qwen3-8B` (Coding & Chat) dual-endpoint architecture (`:8080` / `:8081`) with `0.00s` switching when both are loaded.
  - Browser `getDisplayMedia()` Screen Share + cross-platform native OS capture fallback (`/api/screen/capture`).
- **Jarvis Local Desktop Automation (`./ui/server.py`)**:
  - **Layer 1 Deterministic Fast-Path**: Instant app launching with fuzzy name matching across macOS `.app`, Windows Start Menu/URIs, and Linux `.desktop` entries (`open appstore`, `open vs code`, `open whatsapp`), open-and-search/type (`open App Store and type Telegram`), and WhatsApp messaging using `./ui/contacts.json` (copy from `./ui/contacts.example.json`).
  - **Layer 2 Structured JSON Agent**: Uses `"response_format": {"type": "json_object"}` so local LLMs execute multi-step desktop actions (`open_app`, `whatsapp_send`, `create_file`, `make_dir`, `open_in_vscode`, `open_path`, `type_text`, `press_shortcut`, `wait`, `system_control`, `run_applescript`, `run_command`) cleanly with OS security guardrails.
- **Fast Offline Image & Video Studio (`ComfyUI`)**:
  - Simplified 3-step interface (**Upload Image → Describe → How Many Images**) with live progress bar and elapsed timer.
  - Auto-routes between `SDXL-Turbo` FP16 (`sdxl_turbo_create_api.json` / `sdxl_turbo_edit_api.json` — ~4s warm generation), `FLUX.1-schnell` / `FLUX.1-Kontext` GGUF, and `LTX-Video` FP8 (`./workflows/`).
- **Offline Self-Updating Training Brain & RAG (`./ui/training_store.py`, `./ui/rag_store.py`, `./ui/skills_router.py`)**:
  - SQLite FTS5 indexing for `.md` skills, documents, `.pdf` text extraction, custom rules, and LoRA JSONL export—Works identically on desktop and mobile phones.
- **0.05-Second Hot-Attach Architecture (macOS)**:
  - `scripts/Open_Jarvis.command`: Attaches in `<0.1s` if `:8000` is active, or cold-boots non-blockingly (`uvicorn` first, `Qwen3-VL-4B` via persistent NVMe `~/Library/Caches/PortableAI`, and `ComfyUI` after LLM health passes).
  - `scripts/Stop_Jarvis.command`: Stops all daemons and detaches `venv_mac.dmg` for safe USB ejection.

---

## Directory Layout

```text
ai_stack/
├── ui/
│   ├── server.py              # FastAPI backend, Jarvis automation & ComfyUI/LLM proxy
│   ├── rag_store.py           # SQLite FTS5 document RAG
│   ├── skills_router.py       # Dynamic FTS5 skill router
│   ├── training_store.py      # Offline knowledge base & LoRA JSONL dataset
│   ├── security.py            # OWASP guardrails, secret redaction & command sanitizer
│   ├── ui_config.example.json # Default settings, prompts & theme template (auto-loaded or copy to ui_config.json)
│   ├── contacts.example.json  # Template for local WhatsApp contacts (copy to contacts.json)
│   ├── memory.example.json    # Template for persistent user memory (copy to memory.json)
│   └── static/                # Responsive HTML / CSS / vanilla JS frontend
├── workflows/                 # ComfyUI API JSON graphs (SDXL-Turbo, FLUX, LTX-Video)
├── scripts/
│   ├── Open_Jarvis.command    # macOS 0.05s hot-attach launcher
│   ├── Stop_Jarvis.command    # macOS clean shutdown & USB unmount
│   ├── run_mac.command        # macOS workstation runner
│   ├── run_mac_lan.command    # macOS Open LAN runner
│   ├── run_windows.bat        # Windows launcher (--lan supported)
│   ├── run_linux.sh           # Linux launcher (--lan supported)
│   ├── setup_windows.bat      # First-time Windows venv setup
│   ├── setup_linux.sh         # First-time Linux venv setup
│   ├── setup_android_termux.sh # Android Termux offline setup
│   ├── run_android_termux.sh  # Android Termux launcher
│   └── download_models.py     # Resumable HTTP Range downloader for open weights
├── extra_model_paths.yaml     # Relative ComfyUI model paths
├── requirements.txt           # Core Python UI/backend dependencies
└── LICENSE                    # MIT License
```

*(Large binary artifacts—`models/`, `bin/`, `comfyui/`, `skills_library/`, `venv*`, `temp_cache/`, `outputs/`, chat histories, `ui/ui_config.json`, `ui/memory.json`, and `ui/contacts.json`—are excluded from Git for clean open-source distribution and privacy.)*

---

## Quick Start

1. **Install Python Dependencies** (or use OS bootstrap scripts):
   ```bash
   pip install -r requirements.txt
   ```
   - **Windows**: `scripts\setup_windows.bat`
   - **Linux**: `bash scripts/setup_linux.sh`
   - **macOS**: Place `llama-server` under `bin/mac/` and ComfyUI under `comfyui/` (or package into `venv_mac.dmg`).
2. **Download Models to `./models/`**:
   ```bash
   python3 scripts/download_models.py --list
   python3 scripts/download_models.py --profile vision
   ```
   For fast local image generation on 16 GB devices, download `stabilityai/sdxl-turbo` (`sd_xl_turbo_1.0_fp16.safetensors`) into `models/checkpoints/`.
3. **Optional Local Contacts**:
   ```bash
   cp ui/contacts.example.json ui/contacts.json
   ```
4. **Launch**:
   - **macOS**: Double-click `scripts/Open_Jarvis.command` (or `./scripts/run_mac_lan.command` for Wi-Fi/mobile LAN access). Stop cleanly before unplugging USB with `scripts/Stop_Jarvis.command`.
   - **Windows**: Run `scripts\run_windows.bat` (or `scripts\run_windows.bat --lan`).
   - **Linux**: Run `bash scripts/run_linux.sh` (or `--lan`).

---

## Privacy & Portability

All conversations (`ui/history/`), memory (`ui/memory.json`), contacts (`ui/contacts.json`), trained knowledge (`ui/training_kb.db`), and generated media (`outputs/`) stay locally inside your workspace directory (or USB drive) and are excluded from version control via `.gitignore`.
