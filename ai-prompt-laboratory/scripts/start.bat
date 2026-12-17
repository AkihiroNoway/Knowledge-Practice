@echo off
rem AI Prompt Laboratory 起動スクリプト(Windows)
chcp 65001 >nul
cd /d "%~dp0\.."
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js が見つかりません。https://nodejs.org/ から Node.js 22 以上をインストールしてください。
  pause
  exit /b 1
)
if "%PORT%"=="" set PORT=8787
start "" http://127.0.0.1:%PORT%/
node server\index.js
pause
