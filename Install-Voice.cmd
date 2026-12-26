@echo off
setlocal
cd /d "%~dp0"
set "ADB=C:\platform-tools-latest-windows\platform-tools\adb.exe"
if not exist "%ADB%" set "ADB=adb.exe"
"%ADB%" get-state || goto connection
"%ADB%" install -r "%~dp0Nour-Iris.apk" && goto forward
echo.
echo If the message above says INSTALL_FAILED_UPDATE_INCOMPATIBLE, the old Nour must be removed first.
echo Removing it clears the saved camera IP, server address, glasses label and sign-in on the phone.
choice /M "Remove the old Nour and install this version"
if errorlevel 2 goto installError
"%ADB%" uninstall org.nour.app
"%ADB%" install "%~dp0Nour-Iris.apk" || goto installError
:forward
"%ADB%" reverse tcp:8080 tcp:8080 || goto connection
echo Installed. Keep your Gemini server running. Open Nour on your phone.
pause
exit /b 0
:connection
echo Check Wireless debugging and connect exactly one phone, then try again.
pause
exit /b 1
:installError
echo Android did not accept the update. Check the message above.
pause
exit /b 1
