@echo off
rem テスト実行(Windows)  E2E も実行する場合: scripts\run_tests.bat --e2e
chcp 65001 >nul
cd /d "%~dp0.."
set PY=python
where py >nul 2>nul && set PY=py -3
%PY% -m unittest discover -s tests -t tests -v
set RC=%ERRORLEVEL%
if "%1"=="--e2e" (
  set PYTHON=python
  node tests\e2e\e2e_test.js
  if errorlevel 1 set RC=1
)
exit /b %RC%
