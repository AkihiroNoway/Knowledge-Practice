@echo off
chcp 65001 > nul
cd /d "%~dp0"
set PY=python
where py > nul 2>&1 && set PY=py -3
echo == 単体・APIテスト ==
%PY% -m unittest discover -s tests -t . -v
if errorlevel 1 exit /b 1
node -e "require('playwright')" > nul 2>&1
if errorlevel 1 (
  echo == 画面E2Eテスト: Playwright が見つからないため省略しました ==
) else (
  echo == 画面E2Eテスト ==
  node tests\e2e\e2e.js
)
