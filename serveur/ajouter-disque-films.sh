#!/bin/bash
# Ajoute un disque au complet à l'espace des films de la Z200. /mnt/films reste le même dossier, en plus gros.
# À lancer sur la Z200 (en SSH), avec ton utilisateur normal, en donnant un bout du modèle montré par « lsblk -o NAME,SIZE,MODEL » :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/ajouter-disque-films.sh | bash -s -- WD10EZEX
# Pour donner aux films la place que la sauvegarde n'utilise pas (rien n'est effacé dedans).
# Ici, elle garde 32 Go, et 32 Go vont à la musique, dans /mnt/musique :
#   … | bash -s -- --sauvegarde 32 32
# Le nouveau disque est effacé, après une confirmation. Les films déjà là ne bougent pas.
# Chaque film reste entier sur un des disques : si un disque brise, on perd seulement les films qui étaient dessus.
set -euo pipefail

FILMS="/mnt/films"
FSTAB="/etc/fstab"
UNITE="/etc/systemd/system/mnt-films.mount"
ANCIEN="/mnt/stockage"      # où le disque a pu être branché avant d'être donné aux films
SAUVEGARDE="/mnt/sauvegarde"
MUSIQUE="/mnt/musique"
SERVICES=(jellyfin.service conversion-dvd.path)
AVANT=""                    # copie de fstab : remplie seulement pendant le changement
TEMP=""
NEUFS=()                    # les dossiers de disques à ajouter
UUID_MUSIQUE=""
REMETTRE=()                 # ceux à rebrancher si ça rate

refuser() { echo "❌ $* Je n'ai rien changé." >&2; exit 1; }

trouver_disque() {
  local trouves
  trouves=$(lsblk -dnpo NAME,TYPE,MODEL | awk -v m="$1" '$2 == "disk" && index($0, m) { print $1 }')
  [[ -n "$trouves" ]] || refuser "Je ne trouve pas de disque « $1 »."
  [[ "$(wc -l <<< "$trouves")" = 1 ]] || refuser "Il y a plusieurs disques « $1 »."
  echo "$trouves"
}

# Seulement un disque de Windows, un disque vide, ou celui préparé pour /mnt/stockage. Jamais celui d'Ubuntu ou des films.
verifier_disque() {
  local type etiquette point
  while IFS='|' read -r type etiquette point; do
    case "$point" in
      ''|"$ANCIEN") ;;
      "$FILMS"-*) refuser "Ce disque sert déjà pour les films." ;;
      *) refuser "Ce disque sert déjà, dans $point." ;;
    esac
    case "$type:$etiquette" in
      :*|ntfs:*|vfat:*|exfat:*|ext4:stockage) ;;
      *) refuser "Ce disque contient déjà autre chose ($type $etiquette)." ;;
    esac
  done < <(lsblk -Jpo FSTYPE,LABEL,MOUNTPOINT "$1" | python3 -Ic '
import json, sys
def voir(d):
    print("|".join(d.get(c) or "" for c in ("fstype", "label", "mountpoint")))
    for e in d.get("children", []):
        voir(e)
for d in json.load(sys.stdin)["blockdevices"]:
    voir(d)')
}

# Ces services restent « activating » pendant tout leur travail : « is-active » dirait non
en_marche() { [[ "$(systemctl show -p ActiveState --value "$1")" =~ ^(active|activating)$ ]]; }

verifier_repos() {
  if en_marche copie-dvd.service || pgrep -f 'copie-dvd (auto|copier)' >/dev/null || pgrep -x makemkvcon >/dev/null; then
    refuser "Un DVD est en train de se copier. Recommence quand le tiroir s'ouvre."
  fi
  if en_marche conversion-dvd.service; then
    refuser "Un film se convertit, et il recommencerait à zéro. Attends que « copie-dvd » n'en montre plus."
  fi
  if pgrep -f 'sauvegarde\.sh' >/dev/null; then refuser "La sauvegarde est en marche. Recommence dans quelques minutes."; fi
}

# Montre ce qu'il y a encore sur le disque, sans rien y écrire
montrer_contenu() {
  local part dossier="$TEMP/voir" reste
  mkdir -p "$dossier"
  while read -r part; do
    if ! sudo mount -o ro "$part" "$dossier" 2>/dev/null; then
      echo "   $part : je ne peux pas regarder dedans"
      continue
    fi
    reste=$(sudo find "$dossier" -mindepth 1 \( -name 'System Volume Information' -o -name '$RECYCLE.BIN' -o -name 'lost+found' \) -prune -o -type f -printf '      %P\n' | awk 'NR <= 10')
    sudo umount "$dossier"
    if [[ -n "$reste" ]]; then echo "   ⚠️ $part contient encore des fichiers :"; echo "$reste"; else echo "   $part : aucun fichier"; fi
  done < <(lsblk -nrpo NAME,FSTYPE "$1" | awk '$2 != "" { print $1 }')
}

confirmer() {
  local reponse=""
  echo
  lsblk -dno SIZE,MODEL "$1"
  montrer_contenu "$1"
  echo "Tout ce qui est sur ce disque va être effacé. Tes films ne sont pas dessus."
  read -r -p "Écris EFFACE pour continuer : " reponse < /dev/tty || true
  [[ "$reponse" = "EFFACE" ]] || refuser "Annulé."
}

preparer_disque() {
  if mountpoint -q "$ANCIEN"; then sudo umount "$ANCIEN"; fi
  echo 'type=linux' | sudo sfdisk -q --wipe always --wipe-partitions always --label gpt "$1"
  sudo udevadm settle
  PART=$(lsblk -nrpo NAME,TYPE "$1" | awk '$2 == "part" && !n++ { print $1 }')
  sudo mkfs.ext4 -q -F -m 0 -L stockage "$PART"      # prend le nom « films-2 » à la fin : si ça rate avant, on peut recommencer
  UUID_NEUF=$(sudo blkid -s UUID -o value "$PART")
}

partition() { lsblk -nrpo PARTN,NAME "$1" | awk -v n="$2" '$1 == n { print $2 }'; }

# champ DISQUE NUMÉRO start|size : en secteurs
champ() {
  sudo sfdisk -J "$1" | python3 -Ic '
import json, sys
for p in json.load(sys.stdin)["partitiontable"]["partitions"]:
    if p["node"].endswith(sys.argv[1]):
        print(p[sys.argv[2]])' "$2" "$3"
}

verifier_sauvegarde() {
  [[ -f "$UNITE" ]] || refuser "Les disques de films ne sont pas encore réunis."
  [[ "$2" =~ ^[1-9][0-9]*$ ]] || refuser "La taille doit être un nombre de Go, par exemple 64."
  mountpoint -q "$SAUVEGARDE" || refuser "$SAUVEGARDE n'est pas branché."
  [[ "$(findmnt -n -o SOURCE "$SAUVEGARDE")" = "$(partition "$1" 1)" && -n "$(partition "$1" 2)" && -z "$(partition "$1" 3)" ]] \
    || refuser "Les partitions du disque ne sont pas comme prévu."
  [[ "$3" =~ ^[0-9]+$ ]] || refuser "La place de la musique doit être un nombre de Go, par exemple 32."
  if (( $3 > 0 )) && { mountpoint -q "$MUSIQUE" || [[ -n "$(ls -A "$MUSIQUE" 2>/dev/null)" ]]; }; then refuser "$MUSIQUE sert déjà."; fi
  local utilise taille
  utilise=$(df -BG --output=used "$SAUVEGARDE" | tail -n 1 | tr -dc 0-9)
  taille=$(df -BG --output=size "$SAUVEGARDE" | tail -n 1 | tr -dc 0-9)
  (( utilise * 2 < $2 )) || refuser "La sauvegarde utilise déjà $utilise Go : $2 Go, c'est trop serré."
  (( $2 + $3 + 10 < taille )) || refuser "La sauvegarde a seulement $taille Go à partager."
}

# Réduit la sauvegarde sans rien effacer, puis prépare la place libérée. La partition des films n'est jamais déplacée.
partager_sauvegarde() {
  local disque="$1" go="$2" musique="$3" part secteurs debut fin code=0 films=3
  part=$(partition "$disque" 1)
  sudo sfdisk -d "$disque" | tee "$HOME/partitions-avant-films.txt" >/dev/null
  sudo e2fsck -f -p "$part" || code=$?
  (( code <= 1 )) || { echo "❌ La vérification de la sauvegarde a trouvé un problème." >&2; exit 1; }
  sudo resize2fs "$part" "$(( go - 2 ))G"       # d'abord plus petit que la partition, pour ne jamais couper dedans
  echo ",${go}GiB" | sudo sfdisk -q -N 1 "$disque"
  secteurs=$(( $(champ "$disque" 1 start) + $(champ "$disque" 1 size) ))
  debut=$(( (secteurs + 2047) / 2048 * 2048 ))
  fin=$(champ "$disque" 2 start)
  (( fin - debut > 2048 * 1024 )) || { echo "❌ Pas de place libre entre la sauvegarde et les films." >&2; exit 1; }
  if (( musique > 0 )); then
    echo "start=$debut, size=$(( musique * 2097152 )), type=linux" | sudo sfdisk -q --append "$disque"
    debut=$(( debut + musique * 2097152 ))
    films=4
  fi
  echo "start=$debut, size=$(( fin - debut )), type=linux" | sudo sfdisk -q --append "$disque"
  sudo udevadm settle
  sudo resize2fs "$(partition "$disque" 1)"
  if (( musique > 0 )); then
    sudo mkfs.ext4 -q -F -m 0 -L musique "$(partition "$disque" 3)"
    UUID_MUSIQUE=$(sudo blkid -s UUID -o value "$(partition "$disque" 3)")
  fi
  PART=$(partition "$disque" "$films")
  sudo mkfs.ext4 -q -F -m 0 -L stockage "$PART"
  UUID_NEUF=$(sudo blkid -s UUID -o value "$PART")
}

# Le dossier vide est verrouillé : si son disque manque un jour, rien ne s'écrit par erreur sur le disque d'Ubuntu
creer_point() {
  if [[ ! -d "$1" ]]; then sudo mkdir "$1"; fi
  sudo chattr +i "$1"
}

# mergerfs ne connaît pas « nofail », et sans lui un problème de disque bloquerait le démarrage de la Z200 : on passe
# donc par systemd plutôt que par fstab. S'il manque un disque, les films des autres sont montrés quand même.
ecrire_unite() {
  local branches
  branches=$(IFS=:; echo "$*")
  cat > "$TEMP/unite" <<UNIT
[Unit]
Description=Espace des films (plusieurs disques réunis)
DefaultDependencies=no
WantsMountsFor=$*
Conflicts=umount.target
Before=umount.target jellyfin.service

[Mount]
What=$branches
Where=$FILMS
Type=mergerfs
Options=allow_other,category.create=mfs,cache.files=off,minfreespace=20G,fsname=films

[Install]
WantedBy=multi-user.target
UNIT
  sudo install -m 644 "$TEMP/unite" "$UNITE"
}

# ecrire_fstab PREMIER DOSSIER : l'ancienne ligne de /mnt/films devient celle du premier disque, et le nouveau s'ajoute à la fin
ecrire_fstab() {
  awk -v films="$FILMS" -v ancien="$ANCIEN" '
    /^[[:space:]]*#/ { print; next }
    $2 == ancien { next }
    $2 == films { $2 = films "-1" }
    { print }' "$FSTAB" > "$TEMP/fstab"
  echo "UUID=$UUID_NEUF $1 ext4 defaults,nofail 0 2" >> "$TEMP/fstab"
  if [[ -n "$UUID_MUSIQUE" ]]; then echo "UUID=$UUID_MUSIQUE $MUSIQUE ext4 defaults,nofail 0 2" >> "$TEMP/fstab"; fi
  sudo install -m 644 "$TEMP/fstab" "$FSTAB"
}

arreter_services() {
  sudo systemctl stop conversion-dvd.path conversion-dvd.service jellyfin.service
}

repartir_services() {
  sudo systemctl start "${SERVICES[@]}"
}

fin() {
  local code=$?
  trap - EXIT
  if [[ -n "$AVANT" ]]; then
    set +e
    echo "❌ Ça n'a pas marché. Je remets les films comme avant…" >&2
    cd /
    if [[ "$(findmnt -n -o FSTYPE "$FILMS")" = fuse.mergerfs ]]; then sudo systemctl stop mnt-films.mount; fi
    for b in "${NEUFS[@]}"; do if mountpoint -q "$b"; then sudo umount "$b"; fi; done
    sudo install -m 644 "$AVANT" "$FSTAB"
    if [[ -f "$TEMP/unite.avant" ]]; then
      sudo install -m 644 "$TEMP/unite.avant" "$UNITE"
    else
      sudo systemctl disable -q mnt-films.mount 2>/dev/null
      sudo rm -f "$UNITE"
    fi
    sudo systemctl daemon-reload
    for b in "${REMETTRE[@]}"; do if ! mountpoint -q "$b"; then sudo mount "$b"; fi; done
    if ! mountpoint -q "$FILMS"; then sudo systemctl start mnt-films.mount; fi
    repartir_services
    if mountpoint -q "$FILMS"; then echo "   Tes films sont revenus comme avant." >&2; else echo "   ⚠️ $FILMS n'est pas revenu. Envoie-moi ce qui est écrit ici." >&2; fi
  fi
  [[ -z "$TEMP" ]] || rm -rf "$TEMP"
  exit "$code"
}

principal() {
  [[ "$(id -u)" != 0 ]] || refuser "Lance ce script avec ton utilisateur normal, pas avec sudo."
  [[ -n "${1:-}" ]] || refuser "Il manque le modèle du disque, par exemple WD10EZEX."
  local disque branches=() n b go="" musique=0
  mountpoint -q "$FILMS" || refuser "Le disque des films n'est pas branché sur $FILMS."
  if [[ ! -f "$UNITE" ]]; then
    awk -v f="$FILMS" '$2 == f { trouve = 1 } END { exit !trouve }' "$FSTAB" || refuser "$FILMS n'est pas dans $FSTAB."
  fi
  if [[ "$1" = --sauvegarde ]]; then
    go="${2:-64}"
    musique="${3:-0}"
    disque=$(lsblk -npo PKNAME "$(findmnt -n -o SOURCE "$SAUVEGARDE")" | awk 'NR == 1')
    verifier_sauvegarde "$disque" "$go" "$musique"
  else
    disque=$(trouver_disque "$1")
    verifier_disque "$disque"
  fi
  verifier_repos
  TEMP=$(mktemp -d)
  trap fin EXIT

  echo "▶ 1/4 Logiciel qui réunit les disques (ton mot de passe peut être demandé)"
  sudo -v
  if ! command -v mergerfs >/dev/null; then
    sudo apt-get update -qq < /dev/null
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq mergerfs < /dev/null
  fi

  if [[ -f "$UNITE" ]]; then
    IFS=: read -r -a branches <<< "$(sed -n 's/^What=//p' "$UNITE")"
  else
    branches=("$FILMS-1")
    NEUFS+=("$FILMS-1")
  fi
  n=$(( ${#branches[@]} + 1 ))
  branches+=("$FILMS-$n")
  NEUFS+=("$FILMS-$n")
  for b in "${NEUFS[@]}"; do ! mountpoint -q "$b" || refuser "$b sert déjà."; done

  echo "▶ 2/4 Nouveau disque"
  if [[ -n "$go" ]]; then
    echo "   Sauvegarde : $go Go. Musique : $musique Go. Le reste va aux films. Rien n'est effacé."
  else
    confirmer "$disque"
    verifier_repos
    preparer_disque "$disque"
  fi

  echo "▶ 3/4 Réunir les disques (Jellyfin s'arrête une minute)"
  cp "$FSTAB" "$TEMP/fstab.avant"
  sudo cp "$FSTAB" "$FSTAB.avant-films-$n"
  if [[ -f "$UNITE" ]]; then cp "$UNITE" "$TEMP/unite.avant"; fi
  AVANT="$TEMP/fstab.avant"
  cd /
  arreter_services
  sudo systemctl stop mnt-films.mount     # pas « umount » : systemd doit savoir que c'est débranché avant de le rebrancher
  ! mountpoint -q "$FILMS" || { echo "❌ Le disque des films est occupé." >&2; exit 1; }
  if [[ -n "$go" ]]; then
    # Tout ce qui est sur ce disque est débranché avant de toucher à ses partitions
    REMETTRE=("$SAUVEGARDE")
    while read -r b; do if [[ -n "$b" && "$b" != "$SAUVEGARDE" ]]; then REMETTRE+=("$b"); fi; done < <(lsblk -nro MOUNTPOINT "$disque")
    for b in "${REMETTRE[@]}"; do sudo umount "$b"; done
    partager_sauvegarde "$disque" "$go" "$musique"
    for b in "${REMETTRE[@]}"; do sudo mount "$b"; done
  fi
  if [[ -n "$UUID_MUSIQUE" ]]; then NEUFS+=("$MUSIQUE"); fi
  for b in "${NEUFS[@]}"; do creer_point "$b"; done
  ecrire_fstab "$FILMS-$n"
  ecrire_unite "${branches[@]}"
  sudo systemctl daemon-reload
  for b in "${NEUFS[@]}"; do sudo mount "$b"; done
  sudo chmod 755 "$FILMS-$n"
  if [[ -n "$UUID_MUSIQUE" ]]; then sudo chown "$USER": "$MUSIQUE"; fi
  sudo systemctl enable -q mnt-films.mount
  sudo systemctl start mnt-films.mount
  # On écrit et on efface un petit fichier pour être sûr que l'espace réuni marche
  sudo touch "$FILMS/.essai-disque"
  sudo rm "$FILMS/.essai-disque"

  echo "▶ 4/4 Vérification"
  repartir_services
  AVANT=""
  sudo e2label "$PART" "films-$n"
  systemctl is-active "${SERVICES[@]}" || true
  df -h "$FILMS" "${branches[@]}"
  if [[ -n "$go" ]]; then df -h --output=source,size,used,avail,target "$SAUVEGARDE"; fi
  if [[ -n "$UUID_MUSIQUE" ]]; then df -h --output=source,size,used,avail,target "$MUSIQUE"; fi
  echo
  echo "✔ C'est fait! Tes films ont maintenant $(df -h --output=size "$FILMS" | tail -n 1 | tr -d ' ') en tout, et rien ne change dans Jellyfin."
}

principal "$@"
