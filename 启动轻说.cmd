@echo off
chcp 65001 >nul
setlocal
set "QINGSHUO_USER_DATA_DIR=%~dp0.qingshuo-data"
set "ELECTRON_RUN_AS_NODE="
if not exist "%~dp0desktop\build\brand\current-exe.txt" goto release
set /p QINGSHUO_RELATIVE_EXE=<"%~dp0desktop\build\brand\current-exe.txt"
set "QINGSHUO_EXE=%~dp0desktop\build\brand\%QINGSHUO_RELATIVE_EXE%"
if exist "%QINGSHUO_EXE%" goto launch
:release
set "QINGSHUO_EXE=%~dp0desktop\release\win-unpacked\Qingshuo.exe"
if exist "%QINGSHUO_EXE%" goto launch
echo 未找到轻说品牌程序。请在 desktop 目录运行 npm run pack:brand。
echo 程序生成后，重新双击本文件启动轻说。
pause
exit /b 1
:launch
start "" /D "%~dp0desktop" "%QINGSHUO_EXE%"
exit /b 0
