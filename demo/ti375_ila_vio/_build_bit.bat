@echo off
if not defined EFINITY_HOME set EFINITY_HOME=C:\SW\Efinity\2025.2
call %EFINITY_HOME%\bin\setup.bat
cd /d C:\temp\wavedeck\demo\ti375_ila_vio
%EFINITY_HOME%\bin\efx_run.bat counter_top.xml --flow compile
echo EXITCODE=%ERRORLEVEL%
