@echo off
rem 起動スクリプト (Windows)。引数は run.py に渡します。
cd /d "%~dp0"
chcp 65001 > nul
where py > nul 2>&1 && (py -3 run.py %*) || (python run.py %*)
