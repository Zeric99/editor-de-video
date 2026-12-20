@echo off
rem Instala lo necesario (Node, FFmpeg, dependencias, modelo de subtitulos) y compila.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\instalar.ps1" %*
if errorlevel 1 (echo. & echo La instalacion no ha terminado. Lee el mensaje de arriba.)
pause
