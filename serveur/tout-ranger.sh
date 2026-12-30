#!/bin/bash
# La seule commande pour ranger toute la musique de la tour : met le panneau et le rangement à jour, puis lance tout.
# À lancer sur la Z200, avec ton utilisateur normal (pas root) :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/tout-ranger.sh | bash
# Rien n'est effacé. On peut la recoller sans danger : elle reprend où elle était rendue. Elle n'arrête aucune conversion de DVD.
# À la toute fin, pour mettre aussi l'image du dossier dans chaque chanson :  … | bash -s photos
# Pour rendre la clé USB pareille à la tour (demande un OUI, et la vieille chanson part seulement quand la nouvelle est vérifiée) :  … | bash -s cle
set -euo pipefail
BASE="${RANGER_SOURCE:-https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur}"

mettre_panneau_a_jour() {
  local dossier
  dossier=$(systemctl show -p WorkingDirectory --value panneau.service) || return 1
  [[ -d "$dossier/.git" ]] || return 1
  git -C "$dossier" pull -q --ff-only && sudo systemctl restart panneau.service
}

tout_ranger() {
  if [[ "$(id -u)" = "0" ]]; then echo "❌ Lance cette commande avec ton utilisateur normal, pas avec sudo." >&2; exit 1; fi
  if [[ "$(uname -s)" != "Linux" ]]; then
    echo "❌ Tu es sur ton Mac. Cette commande va sur la tour : tape d'abord  ssh alexy@192.168.2.99  puis recolle-la." >&2; exit 1
  fi
  if ! mountpoint -q "${MUSIQUE_DOSSIER:-/mnt/musique}"; then
    echo "❌ L'espace musique n'est pas branché. Je n'ai rien changé." >&2; exit 1
  fi
  local installeur
  installeur=$(curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 "$BASE/installer-musique.sh")
  SANS_CLE=1 bash -c "$installeur" < /dev/null
  echo
  echo "▶ Mise à jour du panneau, pour la page Musique"
  if mettre_panneau_a_jour; then echo "✔ Panneau à jour."; else echo "⚠ Le panneau n'a pas pu se mettre à jour. La musique continue quand même."; fi
  echo
  if [[ "${1:-}" = "cle" ]]; then
    importer-musique ranger-cle < /dev/tty
  else
    importer-musique tout-ranger "$@" < /dev/null
  fi
}

tout_ranger "$@"
