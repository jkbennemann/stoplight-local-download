@echo off
REM Stoplight Documentation Downloader — CLI wrapper for Windows
REM Usage: stoplight download <url> -o ./output
REM        stoplight nav ./output
REM        stoplight rag ./output

setlocal

set "SCRIPT_DIR=%~dp0"

REM Check if node_modules exists
if not exist "%SCRIPT_DIR%node_modules" (
    echo First run detected. Installing dependencies...
    cd /d "%SCRIPT_DIR%" && npm install && npx playwright install chromium
)

npx --prefix "%SCRIPT_DIR%" tsx "%SCRIPT_DIR%src\index.ts" %*
