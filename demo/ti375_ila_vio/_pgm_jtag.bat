@echo off
if not defined EFINITY_HOME set EFINITY_HOME=C:\SW\Efinity\2025.2
call %EFINITY_HOME%\bin\setup.bat >nul
set EFX_HIFTDI_ENABLE=1
call %EFINITY_HOME%\pgm\bin\ftdi_pgm.bat ^
  -m jtag ^
  -u hiftdi://0x0403:0x6011/1 ^
  -b "Generic Board Profile Using FT4232" ^
  C:\temp\wavedeck\demo\ti375_ila_vio\outflow\counter_top.bit
