#!/bin/bash
# Donne plus de place à la musique de la Z200, sur le disque de films le plus vide. /mnt/musique reste le même dossier.
# À lancer sur la Z200 (en SSH), avec ton utilisateur normal, avec le nombre de Go permis pour la musique :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/agrandir-musique.sh | bash -s -- 256
# Aucune partition ne change, les films ne bougent pas, et les conversions et copies de DVD continuent.
# La musique déjà là est copiée et vérifiée avant le changement. L'ancienne place n'est pas effacée.
# Relancé plus tard avec un autre nombre, il change seulement la limite.
set -euo pipefail

MUSIQUE="/mnt/musique"
FILMS="/mnt/films"
FSTAB="/etc/fstab"
UNITE="/etc/systemd/system/mnt-films.mount"
TEMP=""
AVANT=""                    # copie de fstab : remplie seulement pendant le changement

refuser() { echo "❌ $* Je n'ai rien changé." >&2; exit 1; }

go_libres() { df -BG --output=avail "$1" | tail -n 1 | tr -dc 0-9; }

import_en_marche() { systemctl list-units --no-legend --state=active,activating 'importer-musique*.service' | grep -q .; }

# Le disque de films qui a le plus de place
disque_le_plus_vide() {
  local b meilleur="" libre plus=0 branches=()
  IFS=: read -r -a branches <<< "$(sed -n 's/^What=//p' "$UNITE")"
  for b in "${branches[@]}"; do
    mountpoint -q "$b" || continue
    libre=$(go_libres "$b")
    if (( libre > plus )); then plus=$libre; meilleur=$b; fi
  done
  echo "$meilleur"
}

# mettre_limite DOSSIER GO : lue par importer-musique avant chaque chanson
mettre_limite() {
  mkdir -p "$1/.import"
  echo "$2" > "$1/.import/limite-go"
}

copier_musique() { sudo ionice -c 3 rsync -a --delete --exclude=/lost+found "$@" "$MUSIQUE/" "$NOUVEAU/"; }

fin() {
  local code=$?
  trap - EXIT
  if [[ -n "$AVANT" ]]; then
    set +e
    echo "❌ Ça n'a pas marché. Je remets la musique comme avant…" >&2
    sudo install -m 644 "$AVANT" "$FSTAB"
    sudo systemctl daemon-reload
    if ! mountpoint -q "$MUSIQUE"; then sudo mount "$MUSIQUE"; fi
    if mountpoint -q "$MUSIQUE"; then echo "   Ta musique est revenue comme avant." >&2; else echo "   ⚠️ $MUSIQUE n'est pas revenu. Envoie-moi ce qui est écrit ici." >&2; fi
  fi
  [[ -z "$TEMP" ]] || rm -rf "$TEMP"
  exit "$code"
}

principal() {
  local go="${1:-}" disque utilise parent
  [[ "$(id -u)" != 0 ]] || refuser "Lance ce script avec ton utilisateur normal, pas avec sudo."
  [[ "$go" =~ ^[1-9][0-9]*$ ]] || refuser "Il manque le nombre de Go pour la musique, par exemple 256."
  mountpoint -q "$MUSIQUE" || refuser "$MUSIQUE n'est pas branché."
  [[ -O "$MUSIQUE" ]] || refuser "$MUSIQUE n'appartient pas à ton utilisateur."
  if awk -v m="$MUSIQUE" '$1 !~ /^#/ && $2 == m && $4 ~ /(^|,)bind(,|$)/ { trouve = 1 } END { exit !trouve }' "$FSTAB"; then
    mettre_limite "$MUSIQUE" "$go"
    echo "✔ La musique peut maintenant prendre jusqu'à $go Go."
    exit 0
  fi
  if [[ ! -f "$UNITE" ]] || ! mountpoint -q "$FILMS"; then refuser "L'espace des films n'est pas branché."; fi
  if import_en_marche; then refuser "Des chansons sont en train d'être copiées ou triées. Recommence quand « importer-musique » dit que c'est fini."; fi
  disque=$(disque_le_plus_vide)
  [[ -n "$disque" ]] || refuser "Je ne trouve pas de disque de films."
  utilise=$(df -BG --output=used "$MUSIQUE" | tail -n 1 | tr -dc 0-9)
  (( $(go_libres "$disque") > utilise + go + 50 )) || refuser "Il n'y a pas $go Go libres sur $disque."
  parent="$disque/.musique"         # caché : Jellyfin ne le prend pas pour un film
  NOUVEAU="$parent/chansons"

  TEMP=$(mktemp -d)
  trap fin EXIT
  echo "▶ 1/3 Copie de la musique déjà là vers $disque (ton mot de passe peut être demandé)"
  sudo -v
  if ! command -v rsync >/dev/null; then
    sudo apt-get update -qq < /dev/null
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq rsync < /dev/null
  fi
  sudo install -d -m 755 "$parent"
  sudo touch "$parent/.ignore"
  sudo install -d -m 755 -o "$(id -u)" -g "$(id -g)" "$NOUVEAU"
  copier_musique

  echo "▶ 2/3 Vérification de la copie"
  [[ -z "$(copier_musique --checksum --dry-run --itemize-changes)" ]] || refuser "La copie n'est pas pareille à l'original."
  if import_en_marche; then refuser "Une clé vient d'être branchée. Recommence quand « importer-musique » dit que c'est fini."; fi

  echo "▶ 3/3 Changement de place"
  cp "$FSTAB" "$TEMP/fstab.avant"
  sudo cp "$FSTAB" "$FSTAB.avant-musique"
  awk -v m="$MUSIQUE" '$1 !~ /^#/ && $2 == m { print "# ancienne place de la musique, pas effacée : " $0; next } { print }' "$FSTAB" > "$TEMP/fstab"
  echo "$NOUVEAU $MUSIQUE none bind,nofail,x-systemd.requires-mounts-for=$disque 0 0" >> "$TEMP/fstab"
  cd /
  sudo umount "$MUSIQUE" || refuser "La musique est en train de jouer. Arrête-la et recommence."
  AVANT="$TEMP/fstab.avant"
  sudo install -m 644 "$TEMP/fstab" "$FSTAB"
  sudo systemctl daemon-reload
  sudo mount "$MUSIQUE"
  mettre_limite "$MUSIQUE" "$go"
  [[ "$(stat -c %d:%i "$MUSIQUE")" = "$(stat -c %d:%i "$NOUVEAU")" ]]
  AVANT=""
  if systemctl cat importer-musique-tri.path >/dev/null 2>&1; then sudo systemctl restart importer-musique-tri.path; fi

  echo
  echo "✔ C'est fait! La musique peut prendre jusqu'à $go Go, et le reste est aux films. $(find "$MUSIQUE" -path "$MUSIQUE/.import" -prune -o -type f -print | wc -l) chansons sont déjà là."
}

principal "$@"
