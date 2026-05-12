@echo off
if not defined EFINITY_HOME set EFINITY_HOME=C:\SW\Efinity\2025.2
call %EFINITY_HOME%\bin\setup.bat
set PYTHONPATH=%EFINITY_HOME%\debugger\bin;%EFINITY_HOME%\pgm\bin;%PYTHONPATH%
cd /d C:\temp\wavedeck\demo\ti375_ila_vio
(echo g & echo q) | python -m efx_dbg.rtl_gen -f debug_profile.json
echo RTLGEN_EXIT=%ERRORLEVEL%
