@echo off
chcp 65001 > nul
cd /d "%~dp0.."
echo == 単体・APIテスト ==
py -3 -m unittest discover -s tests -t . -v || python -m unittest discover -s tests -t . -v || exit /b 1
where node >nul 2>nul || (echo Node.js がないため E2E はスキップしました ^(未実施^) & exit /b 0)
echo == 画面E2Eテスト ==
node tests\e2e\e2e.mjs
