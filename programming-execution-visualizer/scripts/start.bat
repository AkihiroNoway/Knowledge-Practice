@echo off
rem 起動スクリプト(Windows)。Windows ではリソース制限が使えないため、サンプル限定モードで起動します。
chcp 65001 > nul
cd /d "%~dp0\.."
where py > nul 2>&1
if %errorlevel%==0 (
  py -3 -m pev --mode samples --open %*
) else (
  python -m pev --mode samples --open %*
)
pause
