@echo off
rem Starts VISION in its fast mode: one window, one address.
rem   start.bat          start it (builds the screen the first time)
rem   start.bat build    build the screen again first: use this after the code has changed
cd /d "%~dp0"

if not exist backend\venv\Scripts\python.exe (
  echo The backend is not set up yet. Follow "Setup" in README.md first.
  pause
  exit /b 1
)

if "%1"=="build" goto build
if exist vision-frontend\dist\index.html goto run

:build
echo Building the screen...
pushd vision-frontend
if not exist node_modules call npm install
call npm run build
popd

:run
echo VISION is starting at http://localhost:8000  (close this window to stop it)
start "" /min cmd /c "timeout /t 8 /nobreak >nul & start http://localhost:8000"
cd backend
venv\Scripts\python.exe -m uvicorn api:app --port 8000
