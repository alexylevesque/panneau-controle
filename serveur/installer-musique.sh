#!/bin/bash
# Installe l'importation de la musique sur la Z200 : quand on branche une clé USB, les nouvelles chansons sont prises toutes seules.
# À lancer sur la Z200 (en SSH), avec ton utilisateur normal (pas root) :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-musique.sh | bash
# On peut le relancer sans danger. Il n'arrête aucune conversion de DVD. Un tri en cours reprend où il était rendu.
set -euo pipefail
SOURCE="${MUSIQUE_SOURCE:-https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/musique}"

if [[ "$(id -u)" = "0" ]]; then echo "❌ Lance ce script avec ton utilisateur normal, pas avec sudo." >&2; exit 1; fi

TEMP=$(mktemp -d)
trap 'rm -rf "$TEMP"' EXIT
SERVICES=(importer-musique@.service importer-musique-tri.service importer-musique-tri.path importer-musique-noms.service importer-musique-ranger.service
  importer-musique-reconnaitre.service importer-musique-reconnaitre-tout.service)
for f in importer-musique.py solo.jpg rebassed.jpg album.jpg humour.jpg disque.png artistes.json "${SERVICES[@]}"; do
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 "$SOURCE/$f" -o "$TEMP/$f"
done
# Les pochettes choisies à la main : pochettes.json dit laquelle va dans quel dossier
mkdir "$TEMP/pochettes"
curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 "$SOURCE/pochettes/pochettes.json" -o "$TEMP/pochettes/pochettes.json"
{ grep -oE '"[a-z0-9-]+\.(jpg|png)"' "$TEMP/pochettes/pochettes.json" || true; } | tr -d '"' | while read -r f; do
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 "$SOURCE/pochettes/$f" -o "$TEMP/pochettes/$f"
done

echo "▶ Installation (ton mot de passe peut être demandé)"
if ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null || ! /usr/bin/python3 -Ic 'import mutagen' 2>/dev/null; then
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ffmpeg python3-mutagen < /dev/null
fi
if ! ffmpeg -hide_banner -muxers 2>/dev/null | grep -w chromaprint >/dev/null; then
  echo "❌ Ce ffmpeg ne sait pas reconnaître les chansons (il manque chromaprint). Je n'ai rien installé." >&2; exit 1
fi
sudo install -m 755 "$TEMP/importer-musique.py" /usr/local/bin/importer-musique
sudo install -d /usr/local/share/importer-musique/pochettes
sudo install -m 644 "$TEMP"/{solo,rebassed,album,humour}.jpg "$TEMP/disque.png" "$TEMP/artistes.json" /usr/local/share/importer-musique/
sudo install -m 644 "$TEMP"/pochettes/* /usr/local/share/importer-musique/pochettes/
for f in "${SERVICES[@]}"; do sudo install -m 644 "$TEMP/$f" /etc/systemd/system/; done
# Seulement les clés et disques USB : les disques à l'intérieur de la tour ne sont jamais touchés
cat > "$TEMP/99-importer-musique.rules" <<'REGLE'
ACTION!="remove", SUBSYSTEM=="block", ENV{ID_BUS}=="usb", ENV{ID_FS_USAGE}=="filesystem", ENV{ID_CDROM}!="1", TAG+="systemd", ENV{SYSTEMD_WANTS}+="importer-musique@%k.service"
REGLE
sudo install -m 644 "$TEMP/99-importer-musique.rules" /etc/udev/rules.d/
sudo systemctl daemon-reload
sudo udevadm control --reload
sudo systemctl enable -q importer-musique-noms.service
sudo systemctl enable -q importer-musique-tri.path
sudo systemctl stop importer-musique-tri.path
# Un travail en cours avec l'ancienne version s'arrête net, et la nouvelle reprend où il était rendu.
# KILL et non TERM : sinon, une chanson coupée au milieu de l'écoute pourrait passer pour illisible.
arreter() {
  [[ "$(systemctl show -p ActiveState --value "$1")" == "activating" ]] || return 1
  sudo systemctl kill --signal=KILL "$1"
  while [[ "$(systemctl show -p ActiveState --value "$1")" == *activating ]]; do sleep 1; done
  sudo systemctl reset-failed "$1" 2>/dev/null || true
}
if arreter importer-musique-tri.service; then
  echo "↻ Le tri reprend où il était rendu, avec la nouvelle version."
fi
for service in importer-musique-reconnaitre.service importer-musique-reconnaitre-tout.service; do
  if arreter "$service"; then
    sudo systemctl start --no-block "$service"
    echo "↻ La reconnaissance au son reprend où elle était rendue, avec la nouvelle version."
  fi
done
if arreter importer-musique-noms.service; then
  echo "↻ La recherche des pochettes reprend où elle était rendue, avec la nouvelle version."
fi
sudo systemctl start --no-block importer-musique-noms.service      # range aussi ce qui est déjà là avec la nouvelle version
sudo systemctl start importer-musique-tri.path      # reprend tout seul s'il reste des chansons à trier

echo
if [[ -n "${SANS_CLE:-}" ]]; then
  echo "✔ Rangement à jour."
  exit 0
fi
if mountpoint -q /mnt/musique; then
  echo "✔ C'est prêt! Branche ta clé dans la tour (si elle y est déjà, retire-la et remets-la)."
else
  echo "✔ C'est installé! Il reste à créer l'espace musique (/mnt/musique). D'ici là, une clé branchée ne copie rien."
fi
echo "  Pour voir où c'est rendu :  importer-musique"
