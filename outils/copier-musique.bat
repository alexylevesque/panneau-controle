@echo off
setlocal
title Copier la musique sur la cle
set "CLE=%~d0"
set "DEST=%CLE%\Musique-laptop"
set "SONS=*.mp3 *.flac *.wav *.m4a *.wma *.aac *.ogg *.opus *.aif *.aiff *.ape *.wv"
set "SAUTER=Windows "Program Files" "Program Files (x86)" ProgramData AppData "System Volume Information" *Recycle.Bin"
set "REGLES=/S /XJ /FFT /R:0 /W:0 /MIN:300000 /COPY:DT /NDL /NJH"

if /i "%CLE%"=="%SystemDrive%" goto pascle
robocopy /? >nul 2>&1
if errorlevel 9009 goto vieux

echo.
echo  1. Je compte les chansons. Rien n'est copie pour l'instant.
echo     Ca peut prendre quelques minutes...
echo.
for %%D in (C D E F) do call :compter %%D

echo.
echo  Regarde la ligne "Octets" ou "Bytes", premiere colonne : c'est la place qu'il faut.
echo  Place libre sur ta cle :
dir "%CLE%\" | findstr /i "libres free"
echo.
echo  Prends une photo de cet ecran si tu n'es pas certain.
echo.
set "OK="
set /p "OK=Est-ce que je copie tout sur la cle ? Ecris O pour oui, puis Entree : "
if /i not "%OK%"=="O" goto fin

echo.
echo  2. Je copie. Laisse la cle branchee.
for %%D in (C D E F) do call :copier %%D
echo.
echo  Fini. Si la colonne "ECHEC" ou "FAILED" n'est pas a 0, prends une photo.
echo  Rien n'a ete change ni efface sur ce laptop.
goto fin

:compter
if /i "%1:"=="%CLE%" goto :eof
if not exist "%1:\" goto :eof
echo  --- Disque %1: ---
robocopy "%1:\." "%DEST%\%1" %SONS% %REGLES% /L /NFL /XD %SAUTER%
goto :eof

:copier
if /i "%1:"=="%CLE%" goto :eof
if not exist "%1:\" goto :eof
echo  --- Disque %1: ---
robocopy "%1:\." "%DEST%\%1" %SONS% %REGLES% /NP /XD %SAUTER%
if exist "%DEST%\%1" attrib -h -s "%DEST%\%1"
goto :eof

:pascle
echo  Mets ce fichier sur ta cle USB, puis ouvre-le a partir de la cle.
goto fin

:vieux
echo  Ce Windows est trop vieux pour cette facon de copier. Dis-le a Claude.

:fin
echo.
pause
