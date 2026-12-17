@echo off
rem Active Recall Studio セットアップ(Windows)。--with-ai で AI評価用 SDK を .venv に導入(任意)
chcp 65001 >nul
cd /d "%~dp0.."
set PY=python
where %PY% >nul 2>nul || (where py >nul 2>nul && set PY=py)
%PY% -c "import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)" || (echo Python 3.10 以上をインストールしてください。 & pause & exit /b 1)
if not exist data mkdir data
echo Python ... OK
if "%1"=="--with-ai" (
  %PY% -m venv .venv
  .venv\Scripts\python.exe -m pip install -r requirements-ai.txt
  echo AI評価用の SDK を .venv に導入しました。
)
echo セットアップ完了。起動: scripts\start.bat
