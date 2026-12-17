@echo off
rem Document Quality Inspector 起動(Windows)。ブラウザで http://127.0.0.1:8765/ を開きます。
chcp 65001 > nul
cd /d %~dp0\..
if not exist .venv (
  echo 先に scripts\setup.bat を実行してください
  pause
  exit /b 1
)
call .venv\Scripts\activate.bat
python -m dqi serve --open %*
