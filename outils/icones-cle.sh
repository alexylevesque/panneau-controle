#!/bin/bash
# Sur le Mac : finit la clé que la tour a remplie (« tout-ranger.sh cle »).
#   1. Les vieux dossiers d'albums sans chanson, où il reste juste un cover et une icône, vont dans Documents.
#   2. Chaque dossier de la clé prend son cover comme icône. Ceux qui ont déjà leur icône ne changent pas.
# On peut la recoller sans danger : elle continue où elle était rendue.
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/outils/icones-cle.sh | bash
set -uo pipefail

ICONE=$'Icon\r'
RANGES="${RANGES:-$HOME/Documents/Vieux covers de la clé}"
PAR_FOIS=10
TEMP="$(mktemp -d)"
trap 'rm -rf "$TEMP"' EXIT

arreter() {
  echo "❌ $1" >&2
  exit 1
}

trouver_cle() {
  local d trouvees=()
  for d in "${VOLUMES:-/Volumes}"/*/; do
    if [[ -d "${d}Albums" && -d "${d}Artistes" && -d "${d}Solo" ]]; then trouvees+=("${d%/}"); fi
  done
  [[ ${#trouvees[@]} -gt 0 ]] || arreter "Je ne trouve pas ta clé. Branche-la dans le Mac, puis recommence."
  [[ ${#trouvees[@]} -eq 1 ]] || arreter "Je trouve plusieurs disques avec « Albums » et « Artistes ». Laisse seulement ta clé branchée."
  CLE="${trouvees[0]}"
}

# Vrai seulement si le dossier a une icône, au plus 10 images, et absolument rien d'autre
est_vieux() {
  local autres images
  [[ -e "$1/$ICONE" && ! -L "$1" ]] || return 1
  autres="$(find "$1" ! -type d ! -name "$ICONE" ! -name .DS_Store ! -name '._*' ! -iname '*.jpg' ! -iname '*.jpeg' ! -iname '*.png')" || return 1
  images="$(find "$1" -type f ! -name '._*' ! -name '.pochette.*' \( -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.png' \) | grep -c .)"
  [[ -z "$autres" && "$images" -le 10 ]]
}

ranger_vieux() {
  local d nom la n combien=0
  for d in "$CLE"/*/; do
    d="${d%/}"
    nom="${d##*/}"
    case "$nom" in Albums|Artistes|Solo|Rebassed|Humour|*identifier|Musique-laptop) continue ;; esac
    est_vieux "$d" || continue
    la="$RANGES/$nom"
    n=2
    while [[ -e "$la" ]]; do la="$RANGES/$nom ($n)"; n=$((n + 1)); done
    mkdir -p "$RANGES" && mv "$d" "$la" && [[ ! -e "$d" ]] || arreter "Je n'ai pas pu déplacer « $nom ». Rien n'est perdu."
    combien=$((combien + 1))
  done
  [[ $combien -eq 0 ]] || echo "✔ $combien vieux dossiers sans chanson enlevés de la clé. Leurs covers sont dans $RANGES."
}

# Une image par dossier qui n'a pas son icône : celle que la tour a cachée, sinon son cover
lister() {
  local d image
  for d in "$CLE"/{Solo,Rebassed,Humour,*identifier}/ "$CLE"/{Albums,Artistes}/*/ "$CLE"/Albums/*/CD*/; do
    d="${d%/}"
    for image in "$d"/.pochette.jpg "$d"/.pochette.png "$d"/cover.jpg "$d"/cover.png; do
      [[ -f "$image" ]] || continue
      if [[ "$image" == */.pochette.* || ! -e "$d/$ICONE" ]]; then printf '%s\n%s\n' "$image" "$d"; fi
      break
    done
  done
}

cle_presente() {
  [[ -d "$CLE/Albums" && -d "$CLE/Artistes" ]] || arreter "Le Mac ne voit plus la clé. J'ai mis $1 icônes, et elles restent. Rebranche la clé et recolle la même commande : elle continue avec les autres."
}

# Une plus petite image s'écrit plus vite sur une clé lente. Si ça ne marche pas, l'image d'origine sert.
preparer_images() {
  local image dossier petite n=0
  rm -f "$TEMP"/petite-*
  while IFS= read -r image && IFS= read -r dossier; do
    n=$((n + 1))
    petite="$TEMP/petite-$n.${image##*.}"
    if ! sips -Z 512 "$image" --out "$petite" > /dev/null 2>&1 < /dev/null || [[ ! -s "$petite" ]]; then petite="$image"; fi
    printf '%s\n%s\n' "$petite" "$dossier"
  done < "$1" > "$TEMP/lot"
}

poser_icones() {
  local total faits=0 rates=0 debut=$SECONDS image dossier reponse morceau
  lister > "$TEMP/liste"
  total=$(($(grep -c '' "$TEMP/liste") / 2))
  if [[ $total -eq 0 ]]; then
    echo "✔ Tous les dossiers ont déjà leur icône."
    return
  fi
  echo "⏳ $total dossiers à illustrer. Laisse la clé branchée."
  cat > "$TEMP/icones.js" <<'JXA'
ObjC.import('AppKit');
function run(args) {
  const lignes = $.NSString.stringWithContentsOfFileEncodingError(args[0], $.NSUTF8StringEncoding, null).js.split('\n');
  for (let i = 0; i + 1 < lignes.length; i += 2) {
    const image = $.NSImage.alloc.initWithContentsOfFile(lignes[i]);
    if (!image.isNil()) $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, lignes[i + 1], 0);
  }
}
JXA
  split -l $((PAR_FOIS * 2)) -a 4 "$TEMP/liste" "$TEMP/morceau-"
  for morceau in "$TEMP"/morceau-*; do
    cle_presente "$faits"
    preparer_images "$morceau"
    reponse="$(osascript -l JavaScript "$TEMP/icones.js" "$TEMP/lot" 2>&1 < /dev/null)" || echo "⚠ $reponse" >&2
    cle_presente "$faits"
    while IFS= read -r image && IFS= read -r dossier; do
      if [[ -e "$dossier/$ICONE" ]]; then     # le Mac peut dire oui sans rien écrire : seul le fichier compte
        rm -f "$dossier"/.pochette.jpg "$dossier"/.pochette.png
        faits=$((faits + 1))
      else
        rates=$((rates + 1))
        if [[ $rates -le 5 ]]; then echo "⚠ Pas réussi : $(basename "$dossier")"; fi
      fi
    done < "$morceau"
    if [[ $faits -eq 0 ]]; then arreter "Le Mac n'écrit pas les icônes sur la clé. J'arrête ici. Tes chansons n'ont pas changé."; fi
    echo "⏳ $((faits + rates)) sur $total, encore environ $((((SECONDS - debut) * (total - faits - rates) / (faits + rates) + 59) / 60)) min"
  done
  echo "✔ Icônes mises sur $faits dossiers."
  if [[ $rates -gt 0 ]]; then arreter "$rates dossiers n'ont pas pris leur icône. Recolle la même commande pour les essayer encore."; fi
}

finir() {
  [[ "$(uname)" = "Darwin" ]] || arreter "Cette commande se lance sur le Mac, avec la clé branchée dans le Mac."
  shopt -s nullglob
  trouver_cle
  caffeinate -ims -w $$ > /dev/null 2>&1 < /dev/null &      # le Mac reste réveillé jusqu'à la fin
  ranger_vieux
  poser_icones
  echo "🎉 Clé finie. Éjecte-la dans le Finder avant de la débrancher."
}

finir
