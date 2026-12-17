@echo off
rem Science & Engineering Simulator 起動スクリプト(Windows)
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel%==0 (
  start "" http://127.0.0.1:8765/
  node scripts\serve.js 8765
) else (
  echo Node.js が見つかりません。index.html を直接開きます。
  start "" index.html
)
