@echo off
rem Original Exam Question Studio 起動スクリプト(Windows)
rem 使い方: scripts\start.bat [--with-sample] [--port 8765] [--data-dir .\data]
chcp 65001 > nul
cd /d "%~dp0.."
where py > nul 2>&1
if %errorlevel%==0 (
  py -3 -m eqs.server %*
) else (
  python -m eqs.server %*
)
if errorlevel 1 (
  echo.
  echo 起動に失敗しました。Python 3.9 以上がインストールされているか確認してください。
  pause
)
