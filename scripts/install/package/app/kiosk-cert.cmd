@echo off
rem Owner: Role 3, Jun Kai.
rem The HTTPS certificate of this kiosk PC, with this folder's Node.js (scripts\cert.js):
rem   kiosk-cert.cmd show      what it names, until when, and whether this Windows user trusts it (also a double click)
rem   kiosk-cert.cmd trust     this Windows user trusts it, so the browser stops warning (Windows asks first)
rem   kiosk-cert.cmd untrust   takes that trust away again
rem   kiosk-cert.cmd renew     makes a new certificate now; restart the kiosk, then run trust again
rem Run trust as the Windows user the kiosk browser runs as. --dry-run shows what would change, without changing it.
rem <Jun Kai start>
setlocal
"%~dp0runtime\node\node.exe" "%~dp0scripts\cert.js" %*
set "CODE=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %CODE%
rem <Jun Kai end>
