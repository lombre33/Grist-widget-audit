@echo off
setlocal
rem Installation de l'outil sous Windows, sans droits d'administrateur : double-clic.
rem Prepare Node.js (un Node.js portable dans .outils\node s'il n'y en a pas sur le poste), les dependances (npm ci) et Chromium (axe D).
rem Option --node-portable : prend le Node.js portable meme si le poste en a un. Relancer ce fichier est sans danger.
rem Le script est lu puis execute comme un bloc : la politique d'execution des scripts PowerShell du poste ne s'y applique pas.

cd /d "%~dp0"
set "GWAUDIT_RACINE=%~dp0"
if /i "%~1"=="--node-portable" set "GWAUDIT_NODE_PORTABLE=1"

rem Si ce fichier est lance depuis PowerShell 7, le PSModulePath herite ferait charger a Windows PowerShell des modules d'une autre version : on le laisse se recalculer.
set "PSModulePath="
powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:GWAUDIT_RACINE + 'scripts\installer.ps1')))"
set "code=%errorlevel%"

echo.
pause
exit /b %code%
