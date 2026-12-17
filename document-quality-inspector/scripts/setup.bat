@echo off
rem Document Quality Inspector セットアップ(Windows)
chcp 65001 > nul
cd /d %~dp0\..
where py > nul 2>&1
if %errorlevel% neq 0 (
  echo Python 3.10 以上をインストールしてください: https://www.python.org/downloads/
  pause
  exit /b 1
)
if not exist .venv (
  py -3 -m venv .venv || (echo 仮想環境の作成に失敗しました & pause & exit /b 1)
)
call .venv\Scripts\activate.bat
python -m pip install --upgrade pip
python -m pip install -r requirements.txt || (echo ライブラリのインストールに失敗しました & pause & exit /b 1)
python -m pip install -e . --no-deps
echo.
echo セットアップが完了しました。scripts\start.bat で起動します。
echo 描画検査を行う場合は LibreOffice をインストールしてください(任意): https://ja.libreoffice.org/
pause
