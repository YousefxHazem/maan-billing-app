@echo off
cd /d "%~dp0"
echo Starting Maan Center Billing System...
echo.
if not exist node_modules (
  echo Installing Node.js packages for the first time, please wait...
  call npm install
)
echo Checking Python packages needed for receipt generation...
python -m pip install -r requirements.txt --quiet
if errorlevel 1 (
  echo.
  echo WARNING: Python was not found, or the required packages could not be installed.
  echo Please install Python from https://python.org then run this file again.
  echo ^(During installation, check the box "Add python.exe to PATH"^)
  pause
  exit /b 1
)
echo.
echo ================================================================
echo   Other devices on this same network connect using:
echo   this computer's IPv4 Address shown below, plus :3000
echo   Example: http://192.168.1.42:3000
echo ================================================================
ipconfig | findstr /c:"IPv4 Address"
echo ================================================================
echo.
start "" http://localhost:3000
node server.js
pause
