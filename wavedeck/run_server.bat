@echo off
if not defined EFINITY_HOME set EFINITY_HOME=C:\SW\Efinity\2025.2
call %EFINITY_HOME%\bin\setup.bat
set PYTHONPATH=%EFINITY_HOME%\debugger\bin;%EFINITY_HOME%\pgm\bin;%PYTHONPATH%
set EFX_HIFTDI_ENABLE=1
if not defined EFINITY_USER_DIR set EFINITY_USER_DIR=%USERPROFILE%\Documents\Efinity
if not exist "%EFINITY_USER_DIR%\pgm\boards" mkdir "%EFINITY_USER_DIR%\pgm\boards"
cd /d %~dp0\..
python -m wavedeck --profile demo\ti375_ila\debug_profile.json --profile-dir C:\temp\wavedeck --host 0.0.0.0 --port 8080
