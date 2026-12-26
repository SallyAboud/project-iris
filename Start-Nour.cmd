@echo off
cd /d "%~dp0backend"
if not exist .env copy /Y gemini.example .env >nul
echo Paste your Google AI Studio key after GEMINI_API_KEY= then save and close Notepad.
start "" /wait notepad.exe "%CD%\.env"
echo After saving your key, press any key here to start Nour.
pause >nul
node demo.js
pause
