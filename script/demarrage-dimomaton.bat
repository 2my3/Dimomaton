@echo off
title DIMOMATON - Serveur Node.js

echo ========================================
echo                DIMOMATON
echo ========================================
echo.

:: Mot de passe FTP de ton hebergement OVH (utilise par ovh-sync.js et qr-routes.js)
:: Remplace VOTRE_MOT_DE_PASSE_OVH. Evite les caracteres speciaux & ^ % ! dans le mot de passe.
set "OVH_FTP_PASSWORD=38SbHEJUeVdY"

echo Attente du demarrage d'Apache...
timeout /t 5 /nobreak >nul

echo.
echo Demarrage du serveur Node.js...
echo.

cd /d "D:\xampp\htdocs\dimomaton\script"

node server.js

pause
