@echo off
rem セットアップ (Windows): 仮想環境を作成し依存パッケージを導入する
chcp 65001 >nul
cd /d "%~dp0.."
where py >nul 2>nul && (set PY=py -3) || (set PY=python)
if not exist .venv (
  %PY% -m venv .venv || goto :err
)
.venv\Scripts\python -m pip install --upgrade pip >nul
.venv\Scripts\python -m pip install -r requirements.txt || goto :err
if "%1"=="--with-ocr" .venv\Scripts\python -m pip install -r requirements-ocr.txt
if "%1"=="--dev" .venv\Scripts\python -m pip install -r requirements-dev.txt -r requirements-ocr.txt
.venv\Scripts\python -m pdrl check
echo.
echo セットアップ完了。起動: scripts\start.bat  (サンプルで試す: scripts\start-demo.bat)
pause
exit /b 0
:err
echo セットアップに失敗しました。Python 3.10 以上がインストールされているか確認してください。
pause
exit /b 1
