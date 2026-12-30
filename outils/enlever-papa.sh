#!/bin/bash
# Sur le Mac : enlève « Laptop de papa » de la clé, seulement si chaque fichier est aussi dans Documents, exactement pareil.
# La copie dans Documents ne change jamais.
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/outils/enlever-papa.sh | bash
set -uo pipefail

NOM="Laptop de papa"
COPIE="${COPIE:-$HOME/Documents/$NOM}"

arreter() {
  echo "❌ $1 Je n'ai rien effacé." >&2
  exit 1
}

# Une ligne par fichier : sa somme, deux espaces, son chemin. Les fichiers que le Mac crée tout seul ne comptent pas.
sommes() {
  local lignes combien
  lignes="$(fichiers "$1" -exec shasum -a 256 {} +)" || return 1
  combien="$(fichiers "$1" -exec printf '.\n' \; | grep -c .)"
  [[ "$(printf '%s\n' "$lignes" | grep -c .)" = "$combien" ]] || return 1     # un fichier illisible n'a pas de ligne
  printf '%s\n' "$lignes"
}

fichiers() {
  local dossier="$1"
  shift
  find "$dossier" ! -type d ! -name .DS_Store ! -name '._*' ! -name $'Icon\r' "$@"
}

enlever() {
  [[ "$(uname)" = "Darwin" || -n "${ESSAI:-}" ]] || arreter "Cette commande se lance sur le Mac, avec la clé branchée dans le Mac."
  shopt -s nullglob
  local trouves=("${VOLUMES:-/Volumes}"/*/"$NOM") papa copie cle manquants
  [[ ${#trouves[@]} -gt 0 ]] || arreter "Je ne trouve pas « $NOM » sur une clé branchée dans le Mac."
  [[ ${#trouves[@]} -eq 1 ]] || arreter "Je trouve « $NOM » à plusieurs endroits. Laisse seulement ta clé branchée."
  papa="${trouves[0]}"
  [[ -d "$papa" && ! -L "$papa" ]] || arreter "« $NOM » n'est pas un vrai dossier sur la clé."
  [[ -d "$COPIE" ]] || arreter "Je ne trouve pas la copie dans Documents."
  [[ ! "$papa" -ef "$COPIE" ]] || arreter "La copie et la clé sont le même dossier."

  echo "⏳ Je compare chaque fichier de la clé avec ta copie…"
  cle="$(sommes "$papa")" || arreter "Je n'ai pas pu lire tous les fichiers de la clé."
  copie="$(sommes "$COPIE")" || arreter "Je n'ai pas pu lire toute la copie dans Documents."
  manquants="$(awk 'NR == FNR { vu[$1] = 1; next } NF && !($1 in vu)' <(printf '%s\n' "$copie") <(printf '%s\n' "$cle"))" \
    || arreter "La comparaison n'a pas marché."
  if [[ -n "$manquants" ]]; then
    printf '%s\n' "$manquants" | cut -c67- >&2
    arreter "Ces fichiers de la clé ne sont pas dans ta copie, ou ils sont différents."
  fi

  echo "✔ Tout est dans ta copie, exactement pareil ($(printf '%s\n' "$cle" | grep -c .) fichiers)."
  rm -rf "$papa" && [[ ! -e "$papa" ]] || { echo "⚠ Le dossier n'est pas complètement enlevé de la clé. Ta copie est intacte." >&2; exit 1; }
  echo "✔ « $NOM » est enlevé de la clé. Ta copie reste dans $COPIE."
}

enlever
