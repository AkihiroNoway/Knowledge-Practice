@echo off
rem セットアップ確認スクリプト (Windows)。外部パッケージの導入は不要です。
cd /d "%~dp0"
chcp 65001 > nul
where py > nul 2>&1 && (set PY=py -3) || (set PY=python)
%PY% -c "import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)" || (echo Python 3.10 以上をインストールしてください & pause & exit /b 1)
if not exist data mkdir data
echo 自己診断テストを実行します...
%PY% -m unittest discover -s tests -t . -q || (echo テストに失敗しました & pause & exit /b 1)
echo セットアップ完了。start.bat で起動します。
pause
