@echo off
chcp 65001 >nul
rem テスト実行。--e2e でブラウザE2Eも実行
cd /d "%~dp0.."
where py >nul 2>nul && (set PY=py -3) || (set PY=python)
%PY% -m unittest discover -s tests -t . -v
if "%1"=="--e2e" node tests\e2e\e2e.mjs
