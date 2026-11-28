@echo off
setlocal
chcp 65001 >nul
if not defined AT1_SERVICE_HOME if exist "%~dp0..\service\node.exe" for %%I in ("%~dp0..\service") do set "AT1_SERVICE_HOME=%%~fI"
if not defined AT1_SERVICE_HOME set "AT1_SERVICE_HOME=D:\AT1\service"
if not exist "%AT1_SERVICE_HOME%\node.exe" (
  echo Set AT1_SERVICE_HOME to the extracted AgentTitration service directory.
  pause
  exit /b 1
)
"%AT1_SERVICE_HOME%\node.exe" "%~dp0configure-field.mjs"
set "result=%errorlevel%"
pause
exit /b %result%
