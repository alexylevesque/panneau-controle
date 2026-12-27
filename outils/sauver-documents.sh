#!/bin/bash
# Avant d'effacer le laptop : sauve les documents, et les photos ou vidéos que Windows n'avait pas pu lire.
#   1. Sur le Mac : se met lui-même sur une clé USB, avec la liste de ce qui est déjà sur le Mac.
#   2. Sur le laptop, dans Mint démarré sans l'installer : bash sauver.sh, à partir de cette clé.
# Le disque du laptop est ouvert en lecture seule. Rien n'est effacé nulle part. Se relance sans rien doubler.
set -u
ADRESSE="https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/outils/sauver-documents.sh"
RANGEES="$HOME/Pictures/Photos du laptop"

preparer() {
  local v cles=() n
  [[ -s "$RANGEES/.deja-ranges" ]] || { echo "✘ Je ne trouve pas « Photos du laptop » dans Images."; return 1; }
  for v in /Volumes/*; do
    [[ -d "$v" && ! -L "$v" && -w "$v" && ! -d "$v/Photos-laptop" ]] && cles+=("$v")
  done
  [[ ${#cles[@]} -gt 0 ]] || { echo "✘ Je ne vois pas de clé USB. Branche celle qui n'est PAS la clé de Mint."; return 1; }
  echo "Sur quelle clé je me mets ? (pas la clé de Mint)"
  for n in "${!cles[@]}"; do echo "  $((n + 1))) ${cles[$n]#/Volumes/}   $(df -h "${cles[$n]}" | awk 'NR==2 {print $4}') libres"; done
  read -r -p "Numéro : " n < /dev/tty
  [[ "$n" =~ ^[0-9]+$ && "$n" -ge 1 && "$n" -le ${#cles[@]} ]] || { echo "Annulé."; return 1; }
  v="${cles[$((n - 1))]}"
  curl --proto '=https' --tlsv1.2 -fsSL "$ADRESSE" -o "$v/sauver.sh" && cp "$RANGEES/.deja-ranges" "$v/deja-sur-le-mac.txt" || { echo "✘ Je n'ai pas pu écrire sur la clé."; return 1; }
  if [[ -f "$RANGEES/Vidéos laissées sur la clé.txt" ]]; then cp "$RANGEES/Vidéos laissées sur la clé.txt" "$v/videos-musique.txt"; fi
  echo "✔ C'est sur la clé ${v#/Volumes/}. Éjecte-la, puis branche-la dans le laptop démarré sur Mint."
}

ICI=""; DEST=""; MONTAGE=""; PARTIE=""
fermer() {
  [[ -n "$MONTAGE" ]] && mountpoint -q "$MONTAGE" && sudo umount "$MONTAGE"
  [[ -n "$PARTIE" ]] && sudo blockdev --setrw "$PARTIE"
  [[ -n "$MONTAGE" ]] && rmdir "$MONTAGE" 2>/dev/null
  MONTAGE=""; PARTIE=""
}
go() {
  local octets="$1"
  awk -v o="$octets" 'BEGIN { printf (o < 1e9 ? "%.0f Mo" : "%.1f Go"), (o < 1e9 ? o / 1e6 : o / 1e9) }'
  return 0
}

# copier <liste> <dossier> : liste = chemins relatifs à $MONTAGE séparés par des zéros
copier() {
  local liste="$1" dossier="$2" f d total=0 libre t
  while IFS= read -r -d '' f; do
    [[ -f "$DEST/$dossier/$f" ]] && cmp -s "$MONTAGE/$f" "$DEST/$dossier/$f" && continue
    t=$(stat -c %s "$MONTAGE/$f") && total=$((total + t))
  done < "$liste"
  libre=$(($(df -Pk "$ICI" | awk 'NR==2 {print $4}') * 1024))
  if ((total + 200000000 > libre)); then
    echo "✘ $dossier : il faut $(go $total), et la clé a $(go $libre) libres. Pas copiés."; RATE=$((RATE + 1)); return
  fi
  while IFS= read -r -d '' f; do
    d="$DEST/$dossier/$f"
    [[ -f "$d" ]] && cmp -s "$MONTAGE/$f" "$d" && continue
    if mkdir -p "$(dirname "$d")" && cp --preserve=timestamps "$MONTAGE/$f" "$d" && cmp -s "$MONTAGE/$f" "$d"; then
      :
    else
      RATE=$((RATE + 1)); echo "✘ $f" | tee -a "$DEST/pas-copies.txt"
    fi
  done < "$liste"
}

fouiller() {
  local tmp f nom t s vus=0
  tmp=$(mktemp -d); : > "$tmp/docs"; : > "$tmp/photos"
  local sauter=( -iname Windows -o -iname 'Program Files*' -o -iname ProgramData -o -iname AppData -o -iname 'Application Data'
    -o -iname 'System Volume Information' -o -iname '*Recycle.Bin' -o -iname RECYCLER -o -iname MSOCache )
  cd "$MONTAGE" || return 1
  echo "  Je cherche les documents…"
  find . -mindepth 1 -type d \( "${sauter[@]}" \) -prune -o -type f \( -iregex '.*\.\(docx?\|docm\|dotx?\|xlsx?\|xlsm\|xlsb\|pptx?\|ppsx?\|pdf\|od[tsp]\|rtf\|csv\|pub\|mdb\|accdb\|one\|wps\|wpd\|vcf\|pst\|pages\|numbers\)' \
    -o -path './Users/*' -iname '*.txt' \) ! -name '~$*' -printf '%P\0' > "$tmp/docs" 2>> "$tmp/erreurs"
  # Courriels d'Outlook : cachés dans AppData.
  [[ -d Users ]] && find Users -type f -ipath '*/AppData/*' -iname '*.pst' -print0 >> "$tmp/docs" 2>/dev/null
  echo "  Je compare les photos et les vidéos avec celles du Mac…"
  while IFS= read -r -d '' f; do
    nom="${f##*/}"; t=$(stat -c %s "$f"); vus=$((vus + 1))
    [[ -n "${CONNU["$t/$nom"]:-}" || -n "${MIX["$nom"]:-}" ]] && continue
    s=$(sha256sum < "$f"); s="${s%% *}"
    [[ -n "${EMPREINTE["$s"]:-}" ]] || printf '%s\0' "$f" >> "$tmp/photos"
  done < <(find . -mindepth 1 -type d \( "${sauter[@]}" \) -prune -o -type f -size +19999c -iregex '.*\.\(jpe?g\|jpe\|jfif\|png\|hei[cf]\|webp\|gif\|bmp\|tiff?\|psd\|dng\|cr[23w]\|nef\|arw\|orf\|rw2\|raf\|pef\|srw\|mp4\|mov\|m4v\|avi\|mpe?g\|mpe\|wmv\|3gp\|3g2\|m2?ts\|mkv\|flv\|dv\|mod\|vob\|asf\)' -printf '%P\0' 2>> "$tmp/erreurs")
  local nd np
  nd=$(tr -cd '\0' < "$tmp/docs" | wc -c); np=$(tr -cd '\0' < "$tmp/photos" | wc -c)
  DOCS=$((DOCS + nd)); PHOTOS=$((PHOTOS + np))
  echo "  $nd documents, $vus photos et vidéos regardées, dont $np pas sur le Mac."
  copier "$tmp/docs" "Documents"
  copier "$tmp/photos" "Photos manquantes"
  { tr '\0' '\n' < "$tmp/photos"; } >> "$DEST/photos-manquantes.txt"
  if [[ -s "$tmp/erreurs" ]]; then
    RATE=$((RATE + 1)); echo "  ⚠ Le disque a des endroits illisibles :"; head -5 "$tmp/erreurs"; cat "$tmp/erreurs" >> "$DEST/pas-copies.txt"
  fi
  local b
  for b in Users/*/AppData/Roaming/"Apple Computer"/MobileSync/Backup; do
    [[ -d "$b" && -n "$(ls -A "$b")" ]] && echo "  ⚠ Il y a une sauvegarde d'iPhone ou d'iPad dans iTunes ($(du -sh "$b" | cut -f1)). Pas copiée."
  done
  cd / && rm -rf "$tmp"
}

sauver() {
  local s t p part ma_cle trouve=0
  declare -gA CONNU=() EMPREINTE=() MIX=()
  RATE=0; DOCS=0; PHOTOS=0
  ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; DEST="$ICI/Laptop de papa"
  [[ -s "$ICI/deja-sur-le-mac.txt" ]] || { echo "✘ Il manque deja-sur-le-mac.txt à côté de ce fichier. Refais l'étape du Mac."; return 1; }
  while IFS=$'\t' read -r s t p; do EMPREINTE["$s"]=1; CONNU["$t/${p##*/}"]=1; done < "$ICI/deja-sur-le-mac.txt"
  if [[ -f "$ICI/videos-musique.txt" ]]; then
    while IFS= read -r p; do [[ -n "$p" ]] && MIX["${p##*/}"]=1; done < "$ICI/videos-musique.txt"
  fi
  mkdir -p "$DEST" && : > "$DEST/pas-copies.txt" && : > "$DEST/photos-manquantes.txt" || { echo "✘ Je ne peux pas écrire sur la clé."; return 1; }
  ma_cle=$(findmnt -no SOURCE --target "$ICI")
  trap fermer EXIT
  for part in $(lsblk -rpno NAME,FSTYPE | awk '$2 == "ntfs" {print $1}'); do
    [[ "$part" == "$ma_cle" ]] && continue
    trouve=1; echo "Disque du laptop : $part (en lecture seule)"
    if findmnt -n "$part" > /dev/null && ! sudo umount "$part"; then echo "✘ Ferme les fenêtres ouvertes sur ce disque, puis recommence."; return 1; fi
    PARTIE="$part"; MONTAGE=$(mktemp -d)
    if ! sudo blockdev --setro "$part" || ! sudo mount -t ntfs-3g -o "ro,uid=$(id -u)" "$part" "$MONTAGE"; then
      echo "✘ Je n'arrive pas à ouvrir $part."; RATE=$((RATE + 1)); fermer; continue
    fi
    fouiller; fermer
  done
  [[ $trouve -eq 1 ]] || { echo "✘ Je ne vois pas le disque Windows du laptop. Prends une photo de l'écran."; return 1; }
  echo "J'attends que la clé finisse d'écrire…"; sync
  echo
  if [[ $RATE -gt 0 ]]; then
    echo "✘ N'INSTALLE PAS MINT : tout n'a pas été copié. Prends une photo de l'écran."; return 1
  fi
  rm -f "$DEST/pas-copies.txt"
  echo "✔ Fini : $DOCS documents, et $PHOTOS photos ou vidéos qui manquaient, sont sur la clé dans « Laptop de papa »."
  echo "  Le disque du laptop n'a pas changé. Prends une photo de cet écran."
}

if [[ "$(uname)" == "Darwin" ]]; then preparer; else sauver; fi
