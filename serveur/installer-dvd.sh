#!/bin/bash
# Installe Jellyfin et la copie automatique des DVD sans verrou sur la Z200.
# À lancer sur la Z200 (en SSH), avec ton utilisateur normal (pas root) :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-dvd.sh | bash
# On peut le relancer sans danger : il ne touche pas aux films déjà copiés.
set -euo pipefail
SOURCE="${DVD_SOURCE:-https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/dvd}"
FILMS="/mnt/films"

if [[ "$(id -u)" = "0" ]]; then echo "❌ Lance ce script avec ton utilisateur normal, pas avec sudo." >&2; exit 1; fi
if ! mountpoint -q "$FILMS"; then echo "❌ Le disque des films n'est pas branché sur $FILMS. Je n'ai rien changé." >&2; exit 1; fi

echo "▶ 1/5 Logiciels (ton mot de passe peut être demandé)"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl gnupg ffmpeg lsdvd eject python3 < /dev/null
# Pour lire les disques, le noyau a besoin d'au moins un de ces deux modules
if ! modinfo udf >/dev/null 2>&1 && ! modinfo isofs >/dev/null 2>&1; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "linux-modules-extra-$(uname -r)" < /dev/null
fi

echo "▶ 2/5 Jellyfin"
. /etc/os-release
sudo install -d -m 755 /etc/apt/keyrings
curl --proto '=https' -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key | sudo gpg --dearmor --yes -o /etc/apt/keyrings/jellyfin.gpg
sudo chmod 644 /etc/apt/keyrings/jellyfin.gpg
sudo tee /etc/apt/sources.list.d/jellyfin.sources >/dev/null <<SRC
Types: deb
URIs: https://repo.jellyfin.org/ubuntu
Suites: $VERSION_CODENAME
Components: main
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/jellyfin.gpg
SRC
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq jellyfin < /dev/null

echo "▶ 3/5 Disque des films"
sudo chmod 755 "$FILMS"
sudo install -d -m 755 "$FILMS/.copie-dvd" "$FILMS/.copie-dvd/a-convertir"
sudo touch "$FILMS/.copie-dvd/.ignore"   # Jellyfin saute ce dossier
if findmnt --fstab --target "$FILMS" -n -o TARGET 2>/dev/null | grep -qx "$FILMS"; then
  echo "   Déjà branché au démarrage"
else
  UUID_FILMS=$(findmnt -n -o UUID "$FILMS")
  sudo cp /etc/fstab /etc/fstab.avant-dvd
  echo "UUID=$UUID_FILMS $FILMS ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab >/dev/null
  echo "   Il sera maintenant branché à chaque démarrage"
fi

echo "▶ 4/5 Copie automatique des DVD"
TEMP=$(mktemp -d)
trap 'rm -rf "$TEMP"' EXIT
for f in copie-dvd.py copie-dvd.service conversion-dvd.service conversion-dvd.path 99-copie-dvd.rules; do
  curl -fsSL "$SOURCE/$f" -o "$TEMP/$f"
done
sudo install -m 755 "$TEMP/copie-dvd.py" /usr/local/bin/copie-dvd
sudo install -m 644 "$TEMP/copie-dvd.service" "$TEMP/conversion-dvd.service" "$TEMP/conversion-dvd.path" /etc/systemd/system/
sudo install -m 644 "$TEMP/99-copie-dvd.rules" /etc/udev/rules.d/
sudo systemctl daemon-reload
sudo systemctl enable -q --now conversion-dvd.path
sudo udevadm control --reload

echo "▶ 5/5 Vérification"
if sudo ufw status 2>/dev/null | grep -q "Status: active"; then sudo ufw allow 8096/tcp >/dev/null && echo "   Port 8096 ouvert"; fi
sudo systemctl enable -q --now jellyfin
for _ in $(seq 60); do
  if curl -fs -m 3 http://127.0.0.1:8096/health >/dev/null; then
    IP=$(hostname -I | awk '{print $1}')
    echo
    echo "✔ Installé! Sur ton Mac, dans Safari, tape cette adresse pour créer ton compte Jellyfin :  $IP:8096"
    if sudo blkid -p /dev/sr0 >/dev/null 2>&1; then
      sudo systemctl start --no-block copie-dvd.service
      echo "  Il y a déjà un disque dans la tour : je m'en occupe tout de suite."
    fi
    echo "  Pour voir où une copie est rendue, tape :  copie-dvd"
    exit 0
  fi
  sleep 2
done
echo "❌ Jellyfin ne répond pas. Envoie-moi ce que ça affiche :  journalctl -u jellyfin -n 50" >&2
exit 1
