@echo off
chcp 65001 >nul
cd /d "%~dp0"
call build-tray.bat || exit /b 1
powershell -NoProfile -Command "$d=[Environment]::GetFolderPath('Desktop'); $ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut((Join-Path $d 'MCP本地控制.lnk')); $s.TargetPath=(Resolve-Path '..\..\.desktop-runtime\MCP本地控制.exe').Path; $s.WorkingDirectory=(Resolve-Path '..\..').Path; $s.IconLocation=$s.TargetPath + ',0'; $s.Save()"
start "" "%~dp0..\..\.desktop-runtime\MCP本地控制.exe"
