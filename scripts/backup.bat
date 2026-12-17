@echo off
chcp 65001 >nul
rem 手動バックアップを作成して終了
cd /d "%~dp0.."
where py >nul 2>nul && (py -3 -m app --backup-now %*) || (python -m app --backup-now %*)
