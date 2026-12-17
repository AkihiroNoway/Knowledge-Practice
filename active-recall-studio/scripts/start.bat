@echo off
rem Active Recall Studio 起動スクリプト(Windows)
chcp 65001 >nul
cd /d "%~dp0.."
set PY=python
if exist ".venv\Scripts\python.exe" set PY=.venv\Scripts\python.exe
where %PY% >nul 2>nul || (where py >nul 2>nul && set PY=py)
%PY% -c "import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)" || (echo Python 3.10 以上が必要です。 & pause & exit /b 1)
%PY% run.py %*
