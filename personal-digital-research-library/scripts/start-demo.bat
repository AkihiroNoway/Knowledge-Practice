@echo off
rem デモ起動: 実データとは別の .\demo-data にサンプルを読み込んで起動する
chcp 65001 >nul
cd /d "%~dp0.."
if not exist .venv\Scripts\python.exe (
  echo 先に scripts\setup.bat を実行してください
  pause
  exit /b 1
)
.venv\Scripts\python -m pdrl --data-dir demo-data load-samples
.venv\Scripts\python -m pdrl --data-dir demo-data serve --port 8766 %*
