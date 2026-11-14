@echo off
setlocal
chcp 65001 >nul
if exist "%~dp0host\python\python.exe" goto use_bundled
where python.exe >nul 2>nul
if not errorlevel 1 (
    python.exe -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
    if not errorlevel 1 goto use_python
)
where py.exe >nul 2>nul
if not errorlevel 1 (
    py.exe -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
    if not errorlevel 1 goto use_py
)
echo Extract the Windows ZIP from GitHub Releases, or install Python 3.10 or newer.
if "%~1"=="" pause
exit /b 1

:use_bundled
"%~dp0host\python\python.exe" -B -X utf8 "%~dp0host\setup.py" %*
goto done
:use_python
python.exe -B -X utf8 "%~dp0host\setup.py" %*
goto done
:use_py
py.exe -3 -B -X utf8 "%~dp0host\setup.py" %*
:done
set "READING_SETUP_RESULT=%errorlevel%"
if "%~1"=="" pause
exit /b %READING_SETUP_RESULT%
