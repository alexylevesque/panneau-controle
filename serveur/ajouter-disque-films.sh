#!/bin/bash
# Ajoute un disque au complet à l'espace des films de la Z200. /mnt/films reste le même dossier, en plus gros.
# À lancer sur la Z200 (en SSH), avec ton utilisateur normal, en donnant un bout du modèle montré par « lsblk -o NAME,SIZE,MODEL » :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/ajouter-disque-films.sh | bash -s -- WD10EZEX
# Le nouveau disque est effacé, après une confirmation. Les films déjà là ne bougent pas.
# Chaque film reste entier sur un des disques : si un disque brise, on perd seulement les films qui étaient dessus.
set -euo pipefail

FILMS="/mnt/films"
FSTAB="/etc/fstab"
UNITE="/etc/systemd/system/mnt-films.mount"
ANCIEN="/mnt/stockage"      # où le disque a pu être branché avant d'être donné aux films
SERVICES=(jellyfin.service conversion-dvd.path)
AVANT=""                    # copie de fstab : remplie seulement pendant le changement
TEMP=""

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

verifier_repos() {
  if systemctl is-active -q copie-dvd.service || pgrep -f 'copie-dvd (auto|copier)' >/dev/null || pgrep -x makemkvcon >/dev/null; then
    refuser "Un DVD est en train de se copier. Recommence quand le tiroir s'ouvre."
  fi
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
    reste=$(sudo find "$dossier" -mindepth 1 \( -name 'System Volume Information' -o -name '$RECYCLE.BIN' -o -name 'lost+found' \) -prune -o -type f -printf '      %P\n' | head -n 10)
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
  PART=$(lsblk -nrpo NAME,TYPE "$1" | awk '$2 == "part" { print $1; exit }')
  sudo mkfs.ext4 -q -F -m 0 -L stockage "$PART"      # prend le nom « films-2 » à la fin : si ça rate avant, on peut recommencer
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
  local disque branches=() n b
  mountpoint -q "$FILMS" || refuser "Le disque des films n'est pas branché sur $FILMS."
  if [[ ! -f "$UNITE" ]]; then
    awk -v f="$FILMS" '$2 == f { trouve = 1 } END { exit !trouve }' "$FSTAB" || refuser "$FILMS n'est pas dans $FSTAB."
  fi
  disque=$(trouver_disque "$1")
  verifier_disque "$disque"
  verifier_repos
  TEMP=$(mktemp -d)
  trap fin EXIT

  echo "▶ 1/4 Logiciel qui réunit les disques (ton mot de passe peut être demandé)"
  sudo -v
  if ! command -v mergerfs >/dev/null; then
    sudo apt-get update -qq < /dev/null
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq mergerfs < /dev/null
  fi

  NEUFS=()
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
  confirmer "$disque"
  verifier_repos
  preparer_disque "$disque"

  echo "▶ 3/4 Réunir les disques (Jellyfin s'arrête une minute)"
  cp "$FSTAB" "$TEMP/fstab.avant"
  sudo cp "$FSTAB" "$FSTAB.avant-films-$n"
  if [[ -f "$UNITE" ]]; then cp "$UNITE" "$TEMP/unite.avant"; fi
  AVANT="$TEMP/fstab.avant"
  cd /
  arreter_services
  sudo systemctl stop mnt-films.mount     # pas « umount » : systemd doit savoir que c'est débranché avant de le rebrancher
  ! mountpoint -q "$FILMS" || { echo "❌ Le disque des films est occupé." >&2; exit 1; }
  for b in "${NEUFS[@]}"; do creer_point "$b"; done
  ecrire_fstab "$FILMS-$n"
  ecrire_unite "${branches[@]}"
  sudo systemctl daemon-reload
  for b in "${NEUFS[@]}"; do sudo mount "$b"; done
  sudo chmod 755 "$FILMS-$n"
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
  echo
  echo "✔ C'est fait! Tes films ont maintenant $(df -h --output=size "$FILMS" | tail -n 1 | tr -d ' ') en tout, et rien ne change dans Jellyfin."
}

principal "$@"
