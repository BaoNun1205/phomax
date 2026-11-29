@echo off
setlocal
chcp 65001 >nul
echo Dang kiem tra credit tat ca tai khoan Flow...
echo.
set "GFLOW_CLI_HOME=%~dp0.data\flow"
set "GFLOW_CLI_UPDATE_CHECK=0"
set "PYTHONUTF8=1"
"%~dp0..\tools\gflow-runtime\Scripts\gflow.exe" credits list
echo.
pause
