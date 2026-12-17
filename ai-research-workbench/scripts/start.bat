@echo off
rem AI Research Workbench 起動スクリプト(Windows)
rem 使い方: scripts\start.bat [--port 9000] [--no-samples]
chcp 65001 >nul
cd /d "%~dp0.."
set PY=
where py >nul 2>nul && set PY=py -3
if not defined PY (where python >nul 2>nul && set PY=python)
if not defined PY (
  echo Python 3.9 以上が見つかりません。https://www.python.org/ からインストールしてください。
  pause
  exit /b 1
)
%PY% -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)"
if errorlevel 1 (
  echo Python 3.9 以上が必要です。
  pause
  exit /b 1
)
%PY% run.py --open %*
pause
