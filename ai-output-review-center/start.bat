@echo off
rem AI Output Review Center 起動スクリプト (Windows)
rem   start.bat            既定: http://127.0.0.1:8765/
rem   start.bat --port 9000 --open
chcp 65001 > nul
cd /d "%~dp0"
set PY=python
where py > nul 2>&1 && set PY=py -3
%PY% -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)"
if errorlevel 1 (
  echo Python 3.9 以降が必要です。https://www.python.org/ からインストールしてください。
  pause
  exit /b 1
)
%PY% -m aorc serve %*
