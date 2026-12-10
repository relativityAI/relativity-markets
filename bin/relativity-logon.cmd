@echo off
rem relativity-logon — runs at logon via the Relativity Scheduled Task.
rem Headless: no browser tab on every boot.
set RELATIVITY_NO_BROWSER=1
call "%~dp0relativity.cmd" up
