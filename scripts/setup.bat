@echo off
chcp 65001 >nul
rem 初回セットアップ(Windows)
cd /d "%~dp0.."
where py >nul 2>nul && (set PY=py -3) || (set PY=python)
%PY% -c "import sys,sqlite3; assert sys.version_info>=(3,10), 'Python 3.10以上が必要です'; assert sqlite3.sqlite_version_info>=(3,30,0), 'SQLite 3.30以上が必要です'; print('Python OK')" || (echo Python 3.10 以上を https://www.python.org/ から導入してください。& pause & exit /b 1)
if not exist .env (copy .env.example .env >nul & echo .env を作成しました。) else (echo .env は既に存在するため変更しません。)
if not exist data mkdir data
%PY% -m unittest discover -s tests -t . -q
echo セットアップ完了。起動: scripts\start.bat
pause
