@echo off
setlocal
cd /d "%~dp0\.."
set "ROOT_DIR=%CD%"

set "TMP=%ROOT_DIR%\temp_cache"
set "TEMP=%ROOT_DIR%\temp_cache"
set "PIP_CACHE_DIR=%ROOT_DIR%\temp_cache\pip_cache"
set "UV_CACHE_DIR=%ROOT_DIR%\temp_cache\uv_cache"
set "HF_HOME=%ROOT_DIR%\temp_cache\hf_home"

if not exist "%ROOT_DIR%\temp_cache" mkdir "%ROOT_DIR%\temp_cache"
if not exist "%ROOT_DIR%\outputs" mkdir "%ROOT_DIR%\outputs"
if not exist "%ROOT_DIR%\logs" mkdir "%ROOT_DIR%\logs"
if not exist "%ROOT_DIR%\models\llm" mkdir "%ROOT_DIR%\models\llm"
if not exist "%ROOT_DIR%\models\llm_vision" mkdir "%ROOT_DIR%\models\llm_vision"
if not exist "%ROOT_DIR%\bin\win" mkdir "%ROOT_DIR%\bin\win"

echo === Portable AI Stack: Windows Bootstrap ===
if not exist "%ROOT_DIR%\venv_win" (
    python -m venv --copies "%ROOT_DIR%\venv_win"
)

call "%ROOT_DIR%\venv_win\Scripts\activate.bat"

where uv >nul 2>nul
if %errorlevel%==0 (
    uv pip install --no-cache --link-mode=copy --python "%ROOT_DIR%\venv_win\Scripts\python.exe" ^
        torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu124
    uv pip install --no-cache --link-mode=copy --python "%ROOT_DIR%\venv_win\Scripts\python.exe" ^
        -r "%ROOT_DIR%\comfyui\requirements.txt" ^
        -r "%ROOT_DIR%\comfyui\custom_nodes\ComfyUI-Manager\requirements.txt" ^
        -r "%ROOT_DIR%\comfyui\custom_nodes\ComfyUI-GGUF\requirements.txt" ^
        fastapi "uvicorn[standard]" httpx pydantic
) else (
    python -m pip install --no-cache-dir --upgrade pip
    pip install --no-cache-dir torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu124
    pip install --no-cache-dir ^
        -r "%ROOT_DIR%\comfyui\requirements.txt" ^
        -r "%ROOT_DIR%\comfyui\custom_nodes\ComfyUI-Manager\requirements.txt" ^
        -r "%ROOT_DIR%\comfyui\custom_nodes\ComfyUI-GGUF\requirements.txt" ^
        fastapi "uvicorn[standard]" httpx pydantic
)

echo === Windows setup complete! Run scripts\run_windows.bat to launch. ===
pause
