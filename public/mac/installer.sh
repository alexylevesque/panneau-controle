#!/bin/bash
# Panneau : installe le petit programme du Mac (pile en direct + « Faire sonner »)
# Installer :    curl -s http://ADRESSE:8080/mac/installer.sh | bash
# Désinstaller : curl -s http://ADRESSE:8080/mac/installer.sh | bash -s retirer
# Tout est dans une fonction : bash lit le script en entier avant de commencer (sinon « curl | bash » peut s'arrêter en chemin)
installer() {
PANNEAU="__PANNEAU__"
DOSSIER="$HOME/.panneau"
PLIST="$HOME/Library/LaunchAgents/ca.panneau.mac.plist"

[ "$1" != "maj" ] && { launchctl bootout "gui/$(id -u)/ca.panneau.mac" 2>/dev/null || launchctl unload "$PLIST" 2>/dev/null; }
if [ "$1" = "retirer" ]; then
  rm -rf "$DOSSIER" "$PLIST"
  echo "✔ Panneau retiré du Mac."
  return 0
fi

# Chaque Mac a son nom dans le panneau. Ton premier Mac (déjà installé) reste « mac ».
if [ ! -s "$DOSSIER/id" ]; then
  mkdir -p "$DOSSIER"
  if [ -f "$DOSSIER/agent.sh" ]; then echo mac > "$DOSSIER/id"
  else
    MODELE=$(system_profiler SPHardwareDataType 2>/dev/null | awk -F': ' '/Model Name/{print $2; exit}')
    case "$MODELE" in *"Mac mini"*) T=macmini; BASE=macmini ;; *) T=mac; BASE=mac ;; esac
    echo "$T" > "$DOSSIER/type"
    # « mac » est déjà pris par ton premier Mac : on ajoute un bout de son nom
    SUFFIXE=$(scutil --get LocalHostName 2>/dev/null | tr 'A-Z' 'a-z' | tr -c 'a-z0-9\n' '-' | cut -c1-20)
    if [ "$BASE" = "macmini" ]; then echo macmini > "$DOSSIER/id"; else echo "mac-${SUFFIXE:-2}" > "$DOSSIER/id"; fi
  fi
fi
mkdir -p "$DOSSIER" "$HOME/Library/LaunchAgents"
cat > "$DOSSIER/agent.sh" <<AGENT
#!/bin/bash
PANNEAU="$PANNEAU"
AGENT
cat >> "$DOSSIER/agent.sh" <<'AGENT'
NOM=$(scutil --get ComputerName 2>/dev/null || echo Mac)
ID=$(cat "$HOME/.panneau/id" 2>/dev/null); [ -z "$ID" ] && ID=mac
TYPE=$(cat "$HOME/.panneau/type" 2>/dev/null); [ -z "$TYPE" ] && TYPE=mac
VERSION=24
NCPU=$(sysctl -n hw.ncpu); MEM=$(sysctl -n hw.memsize); PS=$(pagesize)
BOOT=$(sysctl -n kern.boottime | awk -F'[ ,]+' '{print $4}')
SMC="$HOME/.panneau/smc"; CLES=""
# La liste des capteurs de température est longue à trouver : on la cherche en arrière-plan une seule fois et on la garde
FCLES="$HOME/.panneau/cles"
if [ -x "$SMC" ] && [ ! -s "$FCLES" ]; then ( "$SMC" cles > "$FCLES.tmp" 2>/dev/null && mv "$FCLES.tmp" "$FCLES" ) & fi
# (Terminal et Fichiers retirés : on arrête l'ancien serveur de fichiers et on efface ses liens)
pkill -f "panneau/serveur.py" 2>/dev/null
rm -rf "$HOME/.panneau/liens" "$HOME/.panneau/serveur.py" "$HOME/.panneau/cwd" "$HOME/.panneau/essais"

# Lance une commande et l'arrête si elle dépasse N secondes (ex. macOS qui attend une permission).
# Le minuteur n'écrit nulle part : sinon « $(…) » attendait la fin du minuteur (40 s) même quand l'envoi était fini.
avec_delai() { local N=$1; shift; "$@" & local P=$!; ( sleep "$N"; kill $P 2>/dev/null ) >/dev/null 2>&1 & local W=$!; wait $P; local R=$?; kill $W 2>/dev/null; return $R; }
# Messages ouvert (caché) en permanence : sinon chaque envoi attend que l'appli démarre
garder_messages() { pgrep -xq Messages || open -gja Messages 2>/dev/null; }
garder_messages
# Branché sur le secteur, le Mac ne s'endort plus tout seul (l'écran, lui, s'éteint encore) : sinon il ne voit pas
# les messages à envoyer et les envoie seulement à son réveil. Sur batterie, rien ne change.
pgrep -qf "caffeinate -s -w $$" || caffeinate -s -w $$ &
SONNEUR=""
arreter_son() { [ -n "$SONNEUR" ] && kill "$SONNEUR" 2>/dev/null; SONNEUR=""; }
while true; do
  B=$(pmset -g batt)
  PCT=$(echo "$B" | grep -o '[0-9]*%' | head -1 | tr -d '%')
  CHG=false
  echo "$B" | grep -q "AC Power" && ! echo "$B" | grep -q "discharging" && CHG=true
  # Stats : processeur, mémoire, disque, allumé depuis
  CPU=$(ps -A -o %cpu= | awk -v n="$NCPU" '{s+=$1} END {printf "%d", s/n}')
  RAM=$(vm_stat | awk -v ps="$PS" -v m="$MEM" '/Pages active/{a=$3} /Pages wired down/{w=$4} /occupied by compressor/{c=$5} END {printf "%d", (a+w+c)*ps*100/m}')
  DF=$( (df -k /System/Volumes/Data 2>/dev/null || df -k /) | awk 'NR==2{printf "%d %d", $5, $4/1048576}')
  UP=$(( $(date +%s) - BOOT ))
  [ -z "$CLES" ] && CLES=$(cat "$FCLES" 2>/dev/null)
  CAPT=""; [ -x "$SMC" ] && CAPT=$("$SMC" $CLES 2>/dev/null)
  # Si l'arrêt demandé par le panneau a échoué, on le dit au panneau (une fois)
  ERRA=$(head -c 150 "$HOME/.panneau/erreur" 2>/dev/null | tr -d '"\\\n\r'); rm -f "$HOME/.panneau/erreur"
  R=$(curl -s -m 4 -X POST -H 'Content-Type: application/json' \
      -d "{\"id\":\"$ID\",\"type\":\"$TYPE\",\"v\":$VERSION,\"nom\":\"$NOM\",\"batterie\":\"$PCT\",\"enCharge\":$CHG,\"cpu\":${CPU:-0},\"ram\":${RAM:-0},\"disque\":${DF% *},\"libreGo\":${DF#* },\"allume\":$UP,\"memGo\":$((MEM/1073741824)),\"erreurArret\":\"$ERRA\"$CAPT}" \
      "$PANNEAU/api/appareils/action/mac")
  # Nouvelle version du programme sur le panneau : on se met à jour tout seul
  if echo "$R" | grep -q MAJ; then
    curl -s -m 10 "$PANNEAU/mac/installer.sh" -o /tmp/panneau.sh && bash /tmp/panneau.sh maj >/dev/null 2>&1
    # On repart tout de suite avec la nouvelle version (sans attendre que macOS relance le programme)
    exec /bin/bash "$HOME/.panneau/agent.sh"
  fi
  # Interrupteur du panneau : on éteint le Mac pour vrai (comme  > Éteindre, sans la question « Voulez-vous… »)
  if echo "$R" | grep -q ETEINS; then
    arreter_son
    # System Events éteint sans la fenêtre « Voulez-vous éteindre ? » (60 s) ; loginwindow en dernier recours.
    # 20 s au plus par essai : si macOS attend une permission, on ne reste pas pris.
    essai() { ( osascript -e "$1" > "$HOME/.panneau/sortie" 2>&1 & P=$!; ( sleep 20; kill $P 2>/dev/null ) & W=$!; wait $P; R2=$?; kill $W 2>/dev/null; exit $R2 ); }
    # 1) Arrêt direct (si autorisé une fois avec la commande sudoers du guide) : rien ne peut le bloquer
    sudo -n /sbin/shutdown -h now >/dev/null 2>&1 && { sleep 30; continue; }
    # 2) Sinon, arrêt « poli » par macOS (une appli peut l'annuler)
    if ! essai 'tell application "System Events" to shut down'; then
      essai 'tell application "loginwindow" to «event aevtrsdn»' || { echo "macOS a refusé ($(head -c 120 "$HOME/.panneau/sortie")). Regarde l'écran du Mac : il demande peut-être une permission." > "$HOME/.panneau/erreur"; continue; }
    fi
    sleep 30
    # Toujours allumé après 30 s : une appli bloque sûrement l'arrêt
    echo "Le Mac ne s'est pas éteint : une appli a bloqué l'arrêt. Active l'arrêt forcé (voir le guide)." > "$HOME/.panneau/erreur"
    continue
  fi
  if echo "$R" | grep -q SONNE; then
    if [ -z "$SONNEUR" ] || ! kill -0 "$SONNEUR" 2>/dev/null; then
      (
        VOL=$(osascript -e 'output volume of (get volume settings)')
        fin() { pkill -x afplay 2>/dev/null; pkill -f "Panneau : ton Mac" 2>/dev/null; osascript -e "set volume output volume $VOL"; exit 0; }
        trap fin TERM
        osascript -e 'set volume output volume 60' -e 'set volume without output muted'
        ( osascript -e 'display dialog "📍 Panneau : ton Mac est ici!" buttons {"Arrêter"} default button 1 giving up after 120' >/dev/null &&
            curl -s -m 4 -X POST "$PANNEAU/api/appareils/action/arreter" >/dev/null ) &
        for i in $(seq 1 60); do afplay /System/Library/Sounds/Glass.aiff & wait $!; afplay /System/Library/Sounds/Ping.aiff & wait $!; done
        fin
      ) &
      SONNEUR=$!
    fi
  elif [ -n "$SONNEUR" ]; then
    arreter_son
  fi
  # Répondre à un message depuis le panneau : l'appli Messages du Mac l'envoie (même compte iMessage que l'iPhone)
  echo "$R" | grep -q 'ENVOIE:' && garder_messages
  for CMD in $(echo "$R" | grep -o 'ENVOIE:[0-9a-z]*:[0-9a-f]*:[0-9a-f]*'); do
    IFS=: read -r _ N HNOM HTEXTE <<< "$CMD"
    # Le panneau redonne le message tant que l'envoi n'est pas fini : on ne l'envoie qu'une fois
    grep -qx "$N" "$HOME/.panneau/pris" 2>/dev/null && continue
    echo "$N" >> "$HOME/.panneau/pris"; tail -n 50 "$HOME/.panneau/pris" > "$HOME/.panneau/pris.tmp" && mv "$HOME/.panneau/pris.tmp" "$HOME/.panneau/pris"
    (
      A=$(echo "$HNOM" | xxd -r -p); T=$(echo "$HTEXTE" | xxd -r -p)
      DEBUT=$(date +%s)
      # caffeinate : le Mac ne s'endort pas au milieu d'un envoi
      DEJA=$(awk -F'\t' -v n="$A" '$1==n{c=$2} END{print c}' "$HOME/.panneau/cibles" 2>/dev/null)
      SORTIE=$(avec_delai 40 caffeinate -i osascript "$HOME/.panneau/envoyer.applescript" "$A" "$T" "$DEJA" 2>&1); OK=$?
      # On retient le numéro trouvé pour ce nom (le prochain envoi ira direct)
      [ $OK -eq 0 ] && [ -n "$SORTIE" ] && [ "$SORTIE" != "$DEJA" ] && printf '%s\t%s\n' "$A" "$SORTIE" >> "$HOME/.panneau/cibles"
      DUREE=$(( $(date +%s) - DEBUT ))
      SORTIE=$(echo "$SORTIE" | tr -d '"\\\n\r' | head -c 180); [ -z "$SORTIE" ] && SORTIE="pas de réponse (permission à accepter sur le Mac ?)"
      if [ $OK -eq 0 ]; then D="{\"n\":\"$N\",\"ok\":true,\"secondes\":$DUREE,\"cible\":\"$SORTIE\"}"
      else D="{\"n\":\"$N\",\"ok\":false,\"secondes\":$DUREE,\"msg\":\"Messages a refusé : $SORTIE\"}"; fi
      echo "$(date '+%F %T') ok=$OK ${DUREE}s $SORTIE" >> "$HOME/.panneau/envois.log"
      # Réessaie si le panneau n'a pas reçu la réponse (Wi-Fi qui coupe)
      for i in 1 2 3; do curl -s -f -m 5 -X POST -H 'Content-Type: application/json' -d "$D" "$PANNEAU/api/appareils/action/envoiFait" >/dev/null && break; sleep 2; done
    ) &
  done
  # Section Messages : on renvoie les conversations au panneau quand chat.db change (nouveau message, lu, distribué)
  CHATDB="$HOME/Library/Messages/chat.db"
  SIGM=$(sqlite3 -readonly "$CHATDB" "select max(ROWID)||'-'||max(date_read)||'-'||max(date_delivered) from message" 2>&1 | head -c 200)
  # Le panneau n'a pas les contacts (ex. tablette remise à neuf) : on les renvoie tout de suite
  echo "$R" | grep -q CONTACTS && rm -f "$HOME/.panneau/msgs/contacts.ok"
  if [ "$SIGM" != "$SIGM_AVANT" ] || echo "$R" | grep -q MSGS; then
    if [ -z "$MSGPID" ] || ! kill -0 "$MSGPID" 2>/dev/null; then
      SIGM_AVANT="$SIGM"
      avec_delai 30 /bin/bash "$HOME/.panneau/messages.sh" "$PANNEAU" "$ID" >/dev/null 2>&1 &
      MSGPID=$!
    fi
  fi
  # Écrire dans une conversation de la section Messages
  echo "$R" | grep -q 'ECRIS:' && garder_messages
  for CMD in $(echo "$R" | grep -o 'ECRIS:[0-9a-z]*:[0-9a-f]*:[0-9a-f]*:[0-9a-f]*:[0-9a-f]*:[0-9a-f]*'); do
    IFS=: read -r _ N HG HH HS HSEC HTEXTE <<< "$CMD"
    grep -qx "$N" "$HOME/.panneau/pris" 2>/dev/null && continue
    echo "$N" >> "$HOME/.panneau/pris"; tail -n 50 "$HOME/.panneau/pris" > "$HOME/.panneau/pris.tmp" && mv "$HOME/.panneau/pris.tmp" "$HOME/.panneau/pris"
    (
      dex() { [ -n "$1" ] && echo "$1" | xxd -r -p; }
      DEBUT=$(date +%s)
      SORTIE=$(avec_delai 40 caffeinate -i osascript "$HOME/.panneau/ecrire.applescript" "$(dex "$HG")" "$(dex "$HH")" "$(dex "$HS")" "$(dex "$HSEC")" "$(dex "$HTEXTE")" 2>&1); OK=$?
      DUREE=$(( $(date +%s) - DEBUT ))
      SORTIE=$(echo "$SORTIE" | tr -d '"\\\n\r' | head -c 180); [ -z "$SORTIE" ] && SORTIE="pas de réponse (permission à accepter sur le Mac ?)"
      if [ $OK -eq 0 ]; then D="{\"n\":\"$N\",\"ok\":true,\"secondes\":$DUREE,\"cible\":\"$SORTIE\"}"
      else D="{\"n\":\"$N\",\"ok\":false,\"secondes\":$DUREE,\"msg\":\"Messages a refusé : $SORTIE\"}"; fi
      echo "$(date '+%F %T') ecris ok=$OK ${DUREE}s $SORTIE" >> "$HOME/.panneau/envois.log"
      for i in 1 2 3; do curl -s -f -m 5 -X POST -H 'Content-Type: application/json' -d "$D" "$PANNEAU/api/appareils/action/envoiFait" >/dev/null && break; sleep 2; done
    ) &
  done
  # Photo d'un contact (pour l'écran d'appel) : tirée de l'appli Contacts, réduite, envoyée au panneau
  for CMD in $(echo "$R" | grep -o 'PHOTO:[0-9a-f]*'); do
    (
      H=${CMD#PHOTO:}; NOMC=$(echo "$H" | xxd -r -p); TMP="$HOME/.panneau/photo-$H"
      JPG=""; PH=$(avec_delai 20 osascript "$HOME/.panneau/photo.applescript" "$NOMC" "$TMP.tiff" 2>/dev/null)
      # Ni « ok » ni « rien » : macOS attend sûrement la permission d'accès aux Contacts, le panneau redemandera
      [ "$PH" != "ok" ] && [ "$PH" != "rien" ] && exit 0
      if [ "$PH" = "ok" ] && sips -s format jpeg -s formatOptions 80 -Z 400 "$TMP.tiff" --out "$TMP.jpg" >/dev/null 2>&1; then
        JPG=$(base64 -i "$TMP.jpg" | tr -d '\n')
      fi
      printf '{"h":"%s","jpg":"%s"}' "$H" "$JPG" > "$TMP.json"
      curl -s -m 10 -X POST -H 'Content-Type: application/json' --data-binary @"$TMP.json" "$PANNEAU/api/appareils/action/photoMac" >/dev/null
      rm -f "$TMP.tiff" "$TMP.jpg" "$TMP.json"
    ) &
  done
  sleep 3
done
AGENT
chmod +x "$DOSSIER/agent.sh"
# Scripts AppleScript : envoyer un message (Messages) et lire la photo d'un contact (Contacts)
cat > "$DOSSIER/envoyer.applescript" <<'SCPT'
on run argv
	set nom to item 1 of argv
	set texte to item 2 of argv
	-- 0) Le numéro déjà trouvé la dernière fois pour ce nom : direct, sans chercher (bien plus rapide)
	if (count of argv) > 2 then
		set dejaVu to item 3 of argv
		if dejaVu is not "" and dejaVu is not nom then
			tell application "Messages"
				try
					send texte to participant dejaVu of (1st account whose service type = iMessage)
					return dejaVu
				end try
			end tell
		end if
	end if
	-- 1) Une conversation de groupe qui porte ce nom
	tell application "Messages"
		try
			set c to first chat whose name is nom
			send texte to c
			return nom
		end try
	end tell
	-- 2) La fiche du contact (même nom que sur l'iPhone) : son cell, sinon son courriel
	set cible to ""
	tell application "Contacts"
		set ps to every person whose name is nom
		if (count of ps) = 0 then set ps to every person whose nickname is nom
		if (count of ps) > 0 then
			set p to item 1 of ps
			repeat with ph in phones of p
				set lb to ""
				try
					set lb to label of ph as text
				end try
				if cible is "" or lb contains "mobile" or lb contains "iphone" or lb contains "cell" then set cible to value of ph
			end repeat
			if cible is "" and (count of emails of p) > 0 then set cible to value of email 1 of p
		end if
	end tell
	-- Pas de fiche : le nom est sûrement le numéro lui-même
	if cible is "" then set cible to nom
	tell application "Messages"
		try
			send texte to participant cible of (1st account whose service type = iMessage)
		on error
			send texte to participant cible of (1st account whose service type = SMS)
		end try
	end tell
	return cible
end run
SCPT
cat > "$DOSSIER/photo.applescript" <<'SCPT'
on run argv
	set nom to item 1 of argv
	tell application "Contacts"
		set ps to every person whose name is nom
		if (count of ps) = 0 then set ps to every person whose nickname is nom
		if (count of ps) = 0 then return "rien"
		set img to image of item 1 of ps
	end tell
	if img is missing value then return "rien"
	set f to open for access (POSIX file (item 2 of argv)) with write permission
	set eof f to 0
	write img to f
	close access f
	return "ok"
end run
SCPT
# Section Messages : lit les dernières conversations dans chat.db (il faut l'« Accès complet au disque » pour bash)
cat > "$DOSSIER/messages.sh" <<'MSGS'
#!/bin/bash
PANNEAU="$1"; ID="$2"
DB="$HOME/Library/Messages/chat.db"; TMP="$HOME/.panneau/msgs"; mkdir -p "$TMP"
q() { sqlite3 -readonly -json "$DB" "$1" 2> "$TMP/err"; }
envoyer() { curl -s -m 20 -X POST -H 'Content-Type: application/json' --data-binary @"$1" "$PANNEAU/api/appareils/action/messagesMac" >/dev/null; }
CHATS=$(q "select c.ROWID id, c.guid, c.chat_identifier ident, c.display_name nom, c.style, c.service_name svc, max(m.date) d
  from chat c join chat_message_join j on j.chat_id = c.ROWID join message m on m.ROWID = j.message_id
  group by c.ROWID order by d desc limit 30")
if [ $? -ne 0 ] || [ -s "$TMP/err" ]; then
  if grep -qiE 'authori|unable to open|permission' "$TMP/err"; then RA=acces; else RA=erreur; fi
  printf '{"id":"%s","raison":"%s"}' "$ID" "$RA" > "$TMP/envoi.json"; envoyer "$TMP/envoi.json"; exit 0
fi
[ -z "$CHATS" ] && CHATS='[]'
IDS=$(echo "$CHATS" | grep -o '"id": *[0-9]*' | tr -dc '0-9\n' | paste -sd, -); [ -z "$IDS" ] && IDS=0
PARTS=$(q "select j.chat_id c, h.id h from chat_handle_join j join handle h on h.ROWID = j.handle_id where j.chat_id in ($IDS)"); [ -z "$PARTS" ] && PARTS='[]'
MSGS=$(q "select * from (select j.chat_id c, m.ROWID id, m.is_from_me moi, m.date d, m.text t,
    case when m.text is null or m.text = '' or m.text = char(65532) then hex(m.attributedBody) end ab,
    m.cache_has_attachments pj,
    (select a.mime_type from message_attachment_join x join attachment a on a.ROWID = x.attachment_id where x.message_id = m.ROWID limit 1) mime,
    m.is_read lu, m.date_read dr, m.is_delivered di, m.error err, m.service svc, h.id de,
    row_number() over (partition by j.chat_id order by m.date desc) rn
  from chat_message_join j join message m on m.ROWID = j.message_id left join handle h on h.ROWID = m.handle_id
  where j.chat_id in ($IDS) and m.associated_message_type = 0 and m.item_type = 0) where rn <= 40"); [ -z "$MSGS" ] && MSGS='[]'
# Carnet de contacts (noms au lieu des numéros) : relu au plus une fois l'heure
CONTACTS=null
# (une liste par carnet : le panneau les met ensemble)
if [ ! -s "$TMP/contacts.ok" ] || [ -n "$(find "$TMP/contacts.ok" -mmin +60 2>/dev/null)" ]; then
  CONTACTS="["; SEP=""
  for AB in "$HOME/Library/Application Support/AddressBook/AddressBook-v22.abcddb" "$HOME/Library/Application Support/AddressBook/Sources/"*/AddressBook-v22.abcddb; do
    [ -f "$AB" ] || continue
    L=$(sqlite3 -readonly -json "$AB" "select r.ZFIRSTNAME f, r.ZLASTNAME l, r.ZNICKNAME n, r.ZORGANIZATION o, p.ZFULLNUMBER a from ZABCDRECORD r join ZABCDPHONENUMBER p on p.ZOWNER = r.Z_PK
      union all select r.ZFIRSTNAME, r.ZLASTNAME, r.ZNICKNAME, r.ZORGANIZATION, e.ZADDRESS from ZABCDRECORD r join ZABCDEMAILADDRESS e on e.ZOWNER = r.Z_PK" 2>/dev/null)
    [ -n "$L" ] && { CONTACTS="$CONTACTS$SEP$L"; SEP=","; }
  done
  CONTACTS="$CONTACTS]"; [ "$CONTACTS" != "[]" ] && date > "$TMP/contacts.ok"
  # Photos des contacts (petites vignettes du carnet) : envoyées à part, après les conversations
  PHOTOS="["; SEP=""
  for AB in "$HOME/Library/Application Support/AddressBook/AddressBook-v22.abcddb" "$HOME/Library/Application Support/AddressBook/Sources/"*/AddressBook-v22.abcddb; do
    [ -f "$AB" ] || continue
    L=$(sqlite3 -readonly -json "$AB" "select ZFIRSTNAME f, ZLASTNAME l, ZNICKNAME n, ZORGANIZATION o, hex(ZTHUMBNAILIMAGEDATA) img from ZABCDRECORD where length(ZTHUMBNAILIMAGEDATA) > 100" 2>/dev/null)
    [ -n "$L" ] && { PHOTOS="$PHOTOS$SEP$L"; SEP=","; }
  done
  printf '{"photos":%s]}' "$PHOTOS" > "$TMP/photos.json"
fi
printf '{"id":"%s","chats":%s,"parts":%s,"msgs":%s,"contacts":%s}' "$ID" "$CHATS" "$PARTS" "$MSGS" "$CONTACTS" > "$TMP/envoi.json"
envoyer "$TMP/envoi.json"
if [ -s "$TMP/photos.json" ]; then
  curl -s -m 30 -X POST -H 'Content-Type: application/json' --data-binary @"$TMP/photos.json" "$PANNEAU/api/appareils/action/photosCarnet" >/dev/null
  rm -f "$TMP/photos.json"
fi
MSGS
cat > "$DOSSIER/ecrire.applescript" <<'SCPT'
-- Écrire dans une conversation : groupe (guid), sinon la personne (numéro ou courriel), sinon le guid de secours
on run argv
	set g to item 1 of argv
	set h to item 2 of argv
	set svc to item 3 of argv
	set secours to item 4 of argv
	set texte to item 5 of argv
	tell application "Messages"
		if g is not "" then
			send texte to chat id g
			return g
		end if
		if h is not "" then
			if svc is "SMS" then
				try
					send texte to participant h of (1st account whose service type = SMS)
					return h
				end try
			end if
			try
				send texte to participant h of (1st account whose service type = iMessage)
				return h
			end try
			try
				send texte to participant h of (1st account whose service type = SMS)
				return h
			end try
		end if
		if secours is not "" then
			send texte to chat id secours
			return secours
		end if
	end tell
	error "conversation introuvable"
end run
SCPT
# (lus tels quels par osascript : une version compilée pouvait manquer si la compilation échouait)
rm -f "$DOSSIER/envoyer.scpt" "$DOSSIER/photo.scpt"

# Ventilateurs + température : petit outil compilé sur place (il faut les outils de développement d'Apple)
cat > "$DOSSIER/smc.c" <<'SMCSRC'
// Panneau : lit les ventilateurs et la température du Mac (puce SMC), sans mot de passe
// smc cles        -> liste des capteurs de température du processeur
// smc [cles...]   -> ,"ventilos":N,"ventilo":tr/min,"ventiloMax":tr/min,"temp":°C
#include <IOKit/IOKitLib.h>
#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <stdlib.h>

typedef struct { char major, minor, build, reserved[1]; uint16_t release; } Vers;
typedef struct { uint16_t version, length; uint32_t cpuPLimit, gpuPLimit, memPLimit; } PLimit;
typedef struct { uint32_t dataSize; uint32_t dataType; char dataAttributes; } KeyInfo;
typedef struct {
  uint32_t key; Vers vers; PLimit pLimit; KeyInfo keyInfo;
  char result, status, data8; uint32_t data32; unsigned char bytes[32];
} Param;

static io_connect_t con;

static uint32_t cc(const char *s) { return ((uint32_t)s[0] << 24) | ((uint32_t)s[1] << 16) | ((uint32_t)s[2] << 8) | (uint32_t)s[3]; }

static int appel(Param *in, Param *out) {
  size_t n = sizeof(Param);
  return IOConnectCallStructMethod(con, 2, in, sizeof(Param), out, &n) == kIOReturnSuccess && out->result == 0;
}

// Lit une clé ; renvoie 1 et met la valeur dans *v si c'est un nombre connu
static int lire(uint32_t cle, double *v) {
  Param in, out;
  memset(&in, 0, sizeof in); memset(&out, 0, sizeof out);
  in.key = cle; in.data8 = 9;
  if (!appel(&in, &out)) return 0;
  uint32_t taille = out.keyInfo.dataSize, type = out.keyInfo.dataType;
  memset(&in, 0, sizeof in); in.key = cle; in.keyInfo.dataSize = taille; in.data8 = 5;
  memset(&out, 0, sizeof out);
  if (!appel(&in, &out)) return 0;
  unsigned char *b = out.bytes;
  if (type == cc("flt ") && taille == 4) { float f; memcpy(&f, b, 4); *v = f; return 1; }
  if (type == cc("fpe2") && taille == 2) { *v = ((b[0] << 8) | b[1]) / 4.0; return 1; }
  if (type == cc("sp78") && taille == 2) { *v = (int16_t)((b[0] << 8) | b[1]) / 256.0; return 1; }
  if (type == cc("ui8 ") && taille == 1) { *v = b[0]; return 1; }
  if (type == cc("ui16") && taille == 2) { *v = (b[0] << 8) | b[1]; return 1; }
  if (type == cc("ui32") && taille == 4) { *v = ((uint32_t)b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]; return 1; }
  return 0;
}

int main(int argc, char **argv) {
  io_service_t s = IOServiceGetMatchingService(0, IOServiceMatching("AppleSMC"));
  if (!s || IOServiceOpen(s, mach_task_self(), 0, &con) != kIOReturnSuccess) return 1;

  if (argc > 1 && !strcmp(argv[1], "cles")) {
    // Toutes les clés « Tp… » (puces Apple) et « TC… » (Intel) qui donnent une température plausible
    double n;
    if (!lire(cc("#KEY"), &n)) return 1;
    for (uint32_t i = 0; i < (uint32_t)n; i++) {
      Param in, out; memset(&in, 0, sizeof in); memset(&out, 0, sizeof out);
      in.data8 = 8; in.data32 = i;
      if (!appel(&in, &out)) continue;
      char k[5] = { (char)(out.key >> 24), (char)(out.key >> 16), (char)(out.key >> 8), (char)out.key, 0 };
      if (!(k[0] == 'T' && (k[1] == 'p' || k[1] == 'C'))) continue;
      double t;
      if (lire(out.key, &t) && t > 15 && t < 115) printf("%s ", k);
    }
    printf("\n");
    return 0;
  }

  double nb = 0, v, total = 0, max = 0;
  lire(cc("FNum"), &nb);
  int fans = (int)nb;
  for (int i = 0; i < fans && i < 4; i++) {
    char k[5];
    snprintf(k, 5, "F%dAc", i); if (lire(cc(k), &v)) total += v;
    snprintf(k, 5, "F%dMx", i); if (lire(cc(k), &v) && v > max) max = v;
  }
  printf(",\"ventilos\":%d", fans);
  if (fans > 0) printf(",\"ventilo\":%d,\"ventiloMax\":%d", (int)(total / fans), (int)max);

  double somme = 0; int compte = 0;
  for (int i = 1; i < argc; i++) {
    if (strlen(argv[i]) != 4) continue;
    if (lire(cc(argv[i]), &v) && v > 15 && v < 115) { if (v > somme) somme = v; compte++; }
  }
  // Le cœur le plus chaud (comme les apps de stats) : la moyenne cachait les pointes
  if (compte) printf(",\"temp\":%d", (int)(somme + 0.5));
  printf("\n");
  return 0;
}
SMCSRC
if xcode-select -p >/dev/null 2>&1; then
  cc -O2 -o "$DOSSIER/smc" "$DOSSIER/smc.c" -framework IOKit -framework CoreFoundation 2>/dev/null || rm -f "$DOSSIER/smc"
fi

cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ca.panneau.mac</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$DOSSIER/agent.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StartInterval</key><integer>60</integer>
</dict></plist>
PL
[ "$1" = "maj" ] && return 0   # mise à jour : le programme redémarre tout seul avec la nouvelle version
launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
# On le démarre tout de suite (sinon macOS attend parfois avant de le lancer)
launchctl kickstart -k "gui/$(id -u)/ca.panneau.mac" 2>/dev/null
echo "✔ Installé ! Ton Mac apparaît dans le panneau (Appareils) d'ici quelques secondes."
}
installer "$@" < /dev/null
