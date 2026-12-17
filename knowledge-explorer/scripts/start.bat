@echo off
rem Knowledge Explorer 起動スクリプト(Windows)
chcp 65001 > nul
cd /d "%~dp0\.."
set PORT=%1
if "%PORT%"=="" set PORT=8765
where node > nul 2>&1
if %errorlevel%==0 (
  start "" http://127.0.0.1:%PORT%/
  node server.mjs --port %PORT%
  goto :eof
)
where py > nul 2>&1
if %errorlevel%==0 (
  echo Node.js が見つからないため Python で起動します。
  start "" http://127.0.0.1:%PORT%/
  py -3 -m http.server %PORT% --bind 127.0.0.1 --directory app
  goto :eof
)
echo Node.js 18 以上 または Python 3 をインストールしてください。
pause
