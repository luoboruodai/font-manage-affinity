@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
if not exist "%ROOT%\dist\win\font-workspace.exe" if exist "%ROOT%\..\dist\win\font-workspace.exe" for %%I in ("%ROOT%\..") do set "ROOT=%%~fI"
if not exist "%ROOT%\dist\win\font-workspace.exe" goto missing
if not exist "%ROOT%\dist\win\font-engine.exe" goto missing
if not exist "%ROOT%\server\server.cjs" goto missing
if not exist "%ROOT%\scripts\start.cjs" goto missing
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js LTS is required. Install it from https://nodejs.org and run this installer again.
  echo 请先从 https://nodejs.org 安装 Node.js LTS，然后重新运行安装器。
  if /i not "%CI%"=="true" pause
  exit /b 1
)
set "DEST=%LOCALAPPDATA%\Font Manage"
if not exist "%DEST%" mkdir "%DEST%"
if errorlevel 1 goto failed
robocopy "%ROOT%\dist\win" "%DEST%" /E /NFL /NDL /NJH /NJS >nul
if errorlevel 8 goto failed
for %%D in (server web config scripts src) do (
  robocopy "%ROOT%\%%D" "%DEST%\%%D" /E /NFL /NDL /NJH /NJS >nul
  if errorlevel 8 goto failed
)
for %%F in (package.json README.md README.zh-CN.md LICENSE) do if exist "%ROOT%\%%F" (
  copy /y "%ROOT%\%%F" "%DEST%\" >nul
  if errorlevel 1 goto failed
)
> "%DEST%\Font Manage.cmd" echo @echo off
>> "%DEST%\Font Manage.cmd" echo set "FONT_MANAGE_DATA=%%APPDATA%%\Font Manage"
>> "%DEST%\Font Manage.cmd" echo node "%%~dp0scripts\start.cjs"
powershell -NoProfile -Command "$ErrorActionPreference = 'Stop'; $desktop = [Environment]::GetFolderPath('Desktop'); $ws = New-Object -ComObject WScript.Shell; $sc = $ws.CreateShortcut([IO.Path]::Combine($desktop, 'Font Manage.lnk')); $sc.TargetPath = [IO.Path]::Combine($env:LOCALAPPDATA, 'Font Manage', 'Font Manage.cmd'); $sc.WorkingDirectory = [IO.Path]::Combine($env:LOCALAPPDATA, 'Font Manage'); $sc.Description = 'Font Manage for Affinity'; $sc.Save()"
if errorlevel 1 goto failed
echo.
echo Installed / 安装完成
echo %DEST%
echo Open Affinity and enable its local MCP scripting interface.
echo 请打开 Affinity，并启用本机 MCP 脚本接口。
if /i not "%CI%"=="true" start "" "%DEST%\Font Manage.cmd"
if /i not "%CI%"=="true" pause
exit /b 0
:missing
echo Release files are missing. Extract the complete Windows ZIP and run this installer again.
echo 发布文件不完整。请完整解压 Windows ZIP 后重新运行此安装器。
if /i not "%CI%"=="true" pause
exit /b 1
:failed
echo Installation failed. Close Font Manage and run the installer again.
echo 安装失败。请关闭 Font Manage 后重新运行安装器。
if /i not "%CI%"=="true" pause
exit /b 1
