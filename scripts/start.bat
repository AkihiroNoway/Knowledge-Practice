@echo off
chcp 65001 >nul
rem 起動(ブラウザを自動で開く)
cd /d "%~dp0.."
where py >nul 2>nul && (py -3 -m app --open %*) || (python -m app --open %*)
pause
