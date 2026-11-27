@echo off
setlocal
cd /d "%~dp0"
if not exist ".tmp" mkdir ".tmp"
set "TEMP=%CD%\.tmp"
set "TMP=%TEMP%"
if exist ".venv\Scripts\python.exe" goto check_venv
set "PYTHON_EXE=python"
python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>&1
if not errorlevel 1 goto create
set "PYTHON_EXE=py -3"
py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>&1
if not errorlevel 1 goto create
echo [Stock Reveal] Python 3.11+ was not found. Please install Python 3.11+ and retry.
pause
exit /b 1
:check_venv
".venv\Scripts\python.exe" -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>&1
if errorlevel 1 goto old_venv
goto run
:old_venv
echo [Stock Reveal] Existing .venv uses Python below 3.11. Delete .venv and retry with Python 3.11+.
pause
exit /b 1
:create
%PYTHON_EXE% -m venv .venv
if errorlevel 1 goto fail
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto fail
:run
where ffmpeg >nul 2>&1
if errorlevel 1 echo [Stock Reveal] Tip: ffmpeg not found in PATH. Preview/PNG/CSV work, MP4 export needs ffmpeg.
".venv\Scripts\python.exe" app.py
if errorlevel 1 goto fail
exit /b 0
:fail
echo [Stock Reveal] Startup failed. See the error above.
pause
exit /b 1
