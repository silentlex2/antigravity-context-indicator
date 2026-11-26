@echo off
setlocal
rem ---------------------------------------------------------------
rem  Antigravity + context indicator launcher (Windows)
rem
rem  Optional env:
rem    AGY_EXE       full path to Antigravity.exe
rem    AGY_CDP_PORT  DevTools port (default 9333)
rem    AGY_PROXY     proxy for the app, e.g. http://127.0.0.1:7890
rem ---------------------------------------------------------------

if not defined AGY_EXE set "AGY_EXE=%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe"
if not defined AGY_CDP_PORT set "AGY_CDP_PORT=9333"
set "AGY_FLAGS="
if defined AGY_PROXY set "AGY_FLAGS=--proxy-server=%AGY_PROXY%"

if not exist "%AGY_EXE%" (
  echo [agy-ctx] Antigravity.exe not found: %AGY_EXE%
  echo [agy-ctx] set AGY_EXE=^<full path^> and run again
  exit /b 1
)

echo [agy-ctx] starting injector on port %AGY_CDP_PORT%
start "agy-ctx-agent" /min cmd /c node "%~dp0agent.js"

echo [agy-ctx] starting Antigravity
start "" "%AGY_EXE%" --remote-debugging-port=%AGY_CDP_PORT% %AGY_FLAGS%
endlocal
