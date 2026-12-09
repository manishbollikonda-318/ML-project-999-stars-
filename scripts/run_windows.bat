@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0\.."
set "ROOT_DIR=%CD%"

set "LAN_MODE=0"
set "LLM_CHOICE="
for %%A in (%*) do (
    if /I "%%~A"=="--lan" set "LAN_MODE=1"
    if /I "%%~A"=="--vision" set "LLM_CHOICE=vision"
    if /I "%%~A"=="--text" set "LLM_CHOICE=text"
)

set "TMP=%ROOT_DIR%\temp_cache"
set "TEMP=%ROOT_DIR%\temp_cache"
set "PIP_CACHE_DIR=%ROOT_DIR%\temp_cache\pip_cache"
set "UV_CACHE_DIR=%ROOT_DIR%\temp_cache\uv_cache"
set "HF_HOME=%ROOT_DIR%\temp_cache\hf_home"
set "PYTHONDONTWRITEBYTECODE=1"
set "NO_PROXY=127.0.0.1,localhost"

if not exist "%ROOT_DIR%\temp_cache" mkdir "%ROOT_DIR%\temp_cache"
if not exist "%ROOT_DIR%\outputs" mkdir "%ROOT_DIR%\outputs"
if not exist "%ROOT_DIR%\models\llm_vision" mkdir "%ROOT_DIR%\models\llm_vision"

if not exist "%ROOT_DIR%\venv_win\Scripts\activate.bat" (
    echo [ERROR] venv_win not found. Run scripts\setup_windows.bat first.
    pause
    exit /b 1
)

call "%ROOT_DIR%\venv_win\Scripts\activate.bat"

if "%LLM_CHOICE%"=="" (
    for /f "usebackq delims=" %%i in (`python -c "import json; print(json.load(open(r'%ROOT_DIR%\ui\ui_config.json')).get('llm_profile','vision'))" 2^>nul`) do set "LLM_CHOICE=%%i"
)
if "%LLM_CHOICE%"=="" set "LLM_CHOICE=vision"

set "VISION_MODEL="
for %%f in ("%ROOT_DIR%\models\llm_vision\*.gguf") do (
    echo %%~nxf | findstr /B "._" >nul
    if errorlevel 1 (
        echo %%~nxf | findstr /I "mmproj" >nul
        if errorlevel 1 (
            set "VISION_MODEL=%%f"
            goto :found_vis
        )
    )
)
:found_vis

set "VISION_MMPROJ="
for %%f in ("%ROOT_DIR%\models\llm_vision\*mmproj*.gguf") do (
    echo %%~nxf | findstr /B "._" >nul
    if errorlevel 1 (
        set "VISION_MMPROJ=%%f"
        goto :found_mmproj
    )
)
:found_mmproj

set "TEXT_MODEL="
for %%f in ("%ROOT_DIR%\models\llm\*.gguf") do (
    echo %%~nxf | findstr /B "._" >nul
    if errorlevel 1 (
        set "TEXT_MODEL=%%f"
        goto :found_text
    )
)
:found_text

set "LLM_MODEL="
set "MMPROJ_ARG="
if /I not "%LLM_CHOICE%"=="text" if defined VISION_MODEL if defined VISION_MMPROJ (
    set "LLM_MODEL=!VISION_MODEL!"
    set "MMPROJ_ARG=--mmproj "!VISION_MMPROJ!""
) else if defined TEXT_MODEL (
    set "LLM_MODEL=!TEXT_MODEL!"
) else if defined VISION_MODEL (
    set "LLM_MODEL=!VISION_MODEL!"
    if defined VISION_MMPROJ set "MMPROJ_ARG=--mmproj "!VISION_MMPROJ!""
)

if exist "%ROOT_DIR%\bin\win\llama-server.exe" (
    if defined TEXT_MODEL (
        echo Starting Qwen3-8B on http://127.0.0.1:8080...
        start "Portable LLM 8B" /MIN cmd /c ""%ROOT_DIR%\bin\win\llama-server.exe" -m "!TEXT_MODEL!" --host 127.0.0.1 --port 8080 -ngl 99 -t 4 -c 4096 -b 2048 -ub 2048 -fa on -ctk q8_0 -ctv q8_0 --reasoning-format deepseek > "%ROOT_DIR%\temp_cache\llama_server.log" 2>&1"
    )
    if defined VISION_MODEL if defined VISION_MMPROJ (
        echo Starting Qwen3-VL-4B on http://127.0.0.1:8081...
        start "Portable LLM Vision 4B" /MIN cmd /c ""%ROOT_DIR%\bin\win\llama-server.exe" -m "!VISION_MODEL!" --mmproj "!VISION_MMPROJ!" --host 127.0.0.1 --port 8081 -ngl 99 -t 4 -c 4096 -b 2048 -ub 2048 -fa on -ctk q8_0 -ctv q8_0 --reasoning-format deepseek > "%ROOT_DIR%\temp_cache\llama_vision.log" 2>&1"
    )
)

if exist "%ROOT_DIR%\comfyui\main.py" (
    echo Starting ComfyUI on http://127.0.0.1:8188...
    start "Portable ComfyUI Server" /MIN cmd /c "python "%ROOT_DIR%\comfyui\main.py" --extra-model-paths-config "%ROOT_DIR%\extra_model_paths.yaml" --output-directory "%ROOT_DIR%\outputs" --disable-auto-launch --listen 127.0.0.1 --port 8188 > "%ROOT_DIR%\temp_cache\comfyui.log" 2>&1"
)

if "%LAN_MODE%"=="1" (
    set "UI_HOST=0.0.0.0"
    set "PORTABLE_AI_LAN_MODE=1"
    for /f "usebackq delims=" %%i in (`python -c "import socket; s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.connect(('8.8.8.8',80)); print(s.getsockname()[0]); s.close()" 2^>nul`) do set "LOCAL_IP=%%i"
    echo ============================================================
    echo   Portable AI Workstation - Open LAN Mode Active
    echo   Open LAN URL : http://!LOCAL_IP!:8000
    echo   Local URL    : http://127.0.0.1:8000
    echo ============================================================
) else (
    set "UI_HOST=127.0.0.1"
    set "PORTABLE_AI_LAN_MODE=0"
)

echo Starting Portable AI Workstation UI on http://%UI_HOST%:8000...
timeout /t 2 /nobreak >nul
start "" "http://localhost:8000"
python -m uvicorn ui.server:app --host %UI_HOST% --port 8000 --app-dir "%ROOT_DIR%"
pause
