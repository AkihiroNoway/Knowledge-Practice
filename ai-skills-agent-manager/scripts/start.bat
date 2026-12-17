@echo off
rem 起動スクリプト(Windows)。例: scripts\start.bat --with-samples --open
chcp 65001 > nul
cd /d "%~dp0\.."
where py > nul 2>&1 && (py -3 run.py %*) || (python run.py %*)
