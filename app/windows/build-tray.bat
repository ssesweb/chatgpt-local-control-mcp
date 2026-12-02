@echo off
chcp 65001 >nul
cd /d "%~dp0..\.."
call npm run desktop:build-win || exit /b 1
