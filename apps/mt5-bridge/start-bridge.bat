@echo off
setlocal
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo Python is not installed.
  echo Install Python 3 from python.org and tick "Add Python to PATH".
  pause
  exit /b 1
)

echo Checking the MetaTrader5 package...
python -c "import MetaTrader5" >nul 2>nul
if errorlevel 1 (
  echo Installing the MetaTrader5 package. This needs internet.
  python -m pip install --upgrade MetaTrader5
  python -c "import MetaTrader5" >nul 2>nul
  if errorlevel 1 (
    echo Could not install MetaTrader5. Run this by hand: python -m pip install MetaTrader5
    pause
    exit /b 1
  )
)

echo Starting the Veytrix MT5 bridge on port 8765...
echo Keep this window open. Press Ctrl+C to stop the bridge.
python bridge.py

echo.
echo The bridge stopped.
pause
