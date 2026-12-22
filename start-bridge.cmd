@echo off
cd /d "%~dp0"
node tools\local-bridge.mjs
if errorlevel 1 pause
