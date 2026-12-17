@echo off
rem 起動 (実データ用)。データは .\data に保存される
chcp 65001 >nul
cd /d "%~dp0.."
if not exist .venv\Scripts\python.exe (
  echo 先に scripts\setup.bat を実行してください
  pause
  exit /b 1
)
.venv\Scripts\python -m pdrl serve %*
