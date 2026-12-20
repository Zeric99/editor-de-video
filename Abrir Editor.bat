@echo off
rem Abre el editor (compila antes por si hubo cambios: tarda unos segundos).
cd /d "%~dp0"
if not exist node_modules\electron\dist\electron.exe (echo Primero ejecuta Instalar.bat & pause & exit /b 1)
call npm run build --silent || (echo Error al compilar & pause & exit /b 1)
start "" "node_modules\electron\dist\electron.exe" .
