@echo off
rem Starts the chart with live prices from the MetaTrader 5 on this computer. Open MT5 and log in first.
setlocal
cd /d "%~dp0"
set "PY=python"
where py >nul 2>nul && set "PY=py -3"

if not exist "backend\.venv\Scripts\python.exe" (
  echo First run: preparing Python. This takes a few minutes...
  %PY% -m venv backend\.venv
)
if not exist "backend\.venv\Scripts\python.exe" (
  echo Python 3.10 or newer was not found. Install it from https://www.python.org/downloads/ and run this again.
  pause
  exit /b 1
)
backend\.venv\Scripts\python.exe -c "import MetaTrader5, fastapi, uvicorn, httpx, dotenv" 2>nul || backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
backend\.venv\Scripts\python.exe -c "import MetaTrader5" || (
  echo The MetaTrader5 package could not be loaded. Send the lines above to whoever helps you with this project.
  pause
  exit /b 1
)
if not exist "frontend\node_modules\vite" (
  echo First run: preparing the web page...
  pushd frontend
  call npm ci
  popd
)

rem 127.0.0.1: only this computer can reach the bridge.
rem No alert is checked and no Telegram message is sent from this computer. Set it to 0 here only on purpose.
set "MT5_BRIDGE_DISABLE_ALERTS=1"
set "VITE_BACKEND=http://127.0.0.1:8000"
start "MT5 bridge - keep open" /D "%~dp0backend" cmd /k .venv\Scripts\python.exe -m uvicorn server:app --host 127.0.0.1 --port 8000
start "NextBrain Chart - keep open" /D "%~dp0frontend" cmd /k npm run dev -- --host localhost --open /?pro=1
echo Two windows opened. Keep both open while using the chart, and close them to stop.
timeout /t 6 >nul
