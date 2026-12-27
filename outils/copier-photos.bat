@echo off
setlocal
title Copier les photos et les videos sur la cle
set "CLE=%~d0"
set "DEST=%CLE%\Photos-laptop"
set "RESTE=%DEST%\pas-copies.txt"
set "TOUT=%DEST%\verification.txt"
set "REFUS=%DEST%\dossiers-refuses.txt"
set "PHOTOS=*.jpg *.jpeg *.jpe *.jfif *.png *.heic *.heif *.webp *.gif *.bmp *.tif *.tiff *.psd *.dng *.cr2 *.cr3 *.crw *.nef *.arw *.orf *.rw2 *.raf *.pef *.srw"
set "VIDEOS=*.mp4 *.mov *.m4v *.avi *.mpg *.mpeg *.mpe *.wmv *.3gp *.3g2 *.mts *.m2ts *.mkv *.flv *.dv *.mod *.vob *.asf"
set "SAUTER=Windows "Program Files" "Program Files (x86)" ProgramData AppData "System Volume Information" *Recycle.Bin RECYCLER MSOCache"
rem /MIN:20000 : saute les icones et les miniatures de moins de 20 Ko.
set "REGLES=/S /XJ /XX /FFT /R:0 /W:0 /MIN:20000 /COPY:DT /NDL /NJH"

if /i "%CLE%"=="%SystemDrive%" goto pascle
robocopy /? >nul 2>&1
if errorlevel 9009 goto vieux
tasklist /fi "imagename eq robocopy.exe" 2>nul | find /i "robocopy.exe" >nul
if not errorlevel 1 goto occupe

rem Les dossiers des autres comptes sont fermes si on n'est pas administrateur.
set "FERME="
for /d %%U in ("%SystemDrive%\Users\*") do dir "%%U" >nul 2>&1 || call :ferme "%%~nxU"
if defined FERME goto admin
:compte
echo.
echo  1. Je compte les photos et les videos. Rien n'est copie pour l'instant.
echo     Ca peut prendre quelques minutes...
echo.
for %%D in (C D E F) do call :compter %%D

echo.
echo  Regarde la ligne "Octets" ou "Bytes", deuxieme colonne : c'est la place qu'il faut.
echo  (g = Go, m = Mo). S'il y a plusieurs disques, additionne-les.
echo  Place libre sur ta cle :
dir "%CLE%\" | findstr /i "libres free"
echo.
echo  Prends une photo de cet ecran si tu n'es pas certain.
echo.
set "OK="
set /p "OK=Est-ce que je copie tout sur la cle ? Ecris O pour oui, puis Entree : "
if /i not "%OK:~0,1%"=="O" goto fin

echo.
echo  2. Je copie. Laisse la cle branchee.
if not exist "%DEST%" mkdir "%DEST%"
for %%D in (C D E F) do call :copier %%D

echo.
echo  3. Je verifie qu'il ne manque rien...
type nul > "%RESTE%"
type nul > "%REFUS%"
set "RATE="
for %%D in (C D E F) do call :verifier %%D
del "%TOUT%" 2>nul
set "MANQUE=?"
for /f %%N in ('find /c ":" ^< "%RESTE%"') do set "MANQUE=%%N"
echo.
if defined RATE goto pasverifie
if "%MANQUE%"=="?" goto pasverifie
if "%MANQUE%"=="0" goto complet
echo  ATTENTION : il manque %MANQUE% fichiers sur la cle.
echo  Leur liste est dans Photos-laptop\pas-copies.txt.
echo  Relance ce fichier : il saute ce qui est deja copie. Si ca revient, prends une photo.
goto rien

:pasverifie
echo  ATTENTION : je n'ai pas pu verifier la copie. N'efface rien sur ce laptop.
echo  Relance ce fichier. Si ca revient, prends une photo de l'ecran.
goto rien

:complet
del "%RESTE%"
echo  C'EST FINI : toutes les photos et videos trouvees sont sur la cle.
for %%F in ("%REFUS%") do if not "%%~zF"=="0" echo  Des dossiers n'ont pas pu etre ouverts : liste dans Photos-laptop\dossiers-refuses.txt.
if defined FERME echo  Mais pas celles des comptes fermes :%FERME%
:rien
echo  Rien n'a ete change ni efface sur ce laptop.
goto fin

:ferme
set "FERME=%FERME% [%~1]"
goto :eof

:compter
if /i "%1:"=="%CLE%" goto :eof
if not exist "%1:\" goto :eof
echo  --- Disque %1: ---
robocopy "%1:\." "%DEST%\%1" %PHOTOS% %VIDEOS% %REGLES% /L /NFL /XD %SAUTER%
goto :eof

:copier
if /i "%1:"=="%CLE%" goto :eof
if not exist "%1:\" goto :eof
echo  --- Disque %1: ---
robocopy "%1:\." "%DEST%\%1" %PHOTOS% %VIDEOS% %REGLES% /NP /XD %SAUTER%
if exist "%DEST%\%1" attrib -h -s "%DEST%\%1"
goto :eof

:verifier
if /i "%1:"=="%CLE%" goto :eof
if not exist "%1:\" goto :eof
robocopy "%1:\." "%DEST%\%1" %PHOTOS% %VIDEOS% %REGLES% /L /NP /NS /NC /NJS /FP /XD %SAUTER% > "%TOUT%"
if errorlevel 16 set "RATE=1"
rem Les lignes de fichiers commencent par un espace ou une tabulation, les erreurs par la date.
rem Les dossiers illisibles : leurs photos ne peuvent pas etre comptees.
findstr /r /c:"^[0-9].*%1:" "%TOUT%" >> "%REFUS%"
findstr /r /c:"^[ 	].*%1:" "%TOUT%" >> "%RESTE%"
if errorlevel 2 set "RATE=1"
goto :eof

:admin
echo.
echo  Je ne peux pas ouvrir ces comptes :%FERME%
echo  Pour prendre leurs photos aussi : ferme cette fenetre, fais un clic droit
echo  sur copier-photos, puis "Executer en tant qu'administrateur".
echo.
echo  Sinon, appuie sur une touche pour continuer sans eux.
pause >nul
goto compte

:occupe
echo  Une autre copie roule deja sur ce laptop (la musique ?).
echo  Attends qu'elle finisse, puis relance ce fichier.
goto fin

:pascle
echo  Mets ce fichier sur ta cle USB, puis ouvre-le a partir de la cle.
goto fin

:vieux
echo  Ce Windows est trop vieux pour cette facon de copier. Dis-le a Claude.

:fin
echo.
pause
