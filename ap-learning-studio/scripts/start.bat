@echo off
rem AP Learning Studio 起動スクリプト (Windows)
chcp 65001 > nul
cd /d "%~dp0.."
where py >nul 2>nul && (py -3 -m apls --open %* & goto :end)
where python >nul 2>nul && (python -m apls --open %* & goto :end)
echo Python 3.9 以上が見つかりません。https://www.python.org/ からインストールしてください。
pause
:end
