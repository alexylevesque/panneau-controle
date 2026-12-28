#!/bin/bash
# Sur le Mac : met la pochette en icône des nouveaux dossiers d'albums de la clé.
# La tour a laissé une image cachée dans chacun (« importer-musique ranger-cle »). Les autres dossiers ne changent pas.
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/outils/icones-cle.sh | bash
set -uo pipefail

if [[ "$(uname)" != "Darwin" ]]; then
  echo "❌ Cette commande se lance sur le Mac, avec la clé branchée dans le Mac." >&2
  exit 1
fi

faits=0
rates=0
shopt -s nullglob
for image in "${VOLUMES:-/Volumes}"/*/{,Albums/,Artistes/}*/.pochette.{jpg,png} "${VOLUMES:-/Volumes}"/*/{,Albums/}*/CD*/.pochette.png; do
  dossier="$(dirname "$image")"
  resultat="$(osascript -l JavaScript - "$image" "$dossier" <<'JXA'
ObjC.import('AppKit');
function run(args) {
  const image = $.NSImage.alloc.initWithContentsOfFile(args[0]);
  if (image.isNil()) return 'non';
  return $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, args[1], 0) ? 'oui' : 'non';
}
JXA
)"
  if [[ "$resultat" == "oui" ]]; then
    rm -f "$image"
    faits=$((faits + 1))
  else
    echo "⚠ Pas réussi : $(basename "$dossier")"
    rates=$((rates + 1))
  fi
done

if [[ $((faits + rates)) -eq 0 ]]; then
  echo "Aucun nouveau dossier à illustrer. Est-ce que la clé est branchée dans le Mac?"
else
  echo "✔ Pochettes mises sur $faits dossiers."
fi
