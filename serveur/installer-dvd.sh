#!/bin/bash
# Installe Jellyfin et la copie des DVD sans verrou sur la Z200. La copie part toute seule quand on met un disque.
# À lancer sur la Z200 (en SSH), avec ton utilisateur normal (pas root) :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-dvd.sh | bash
# On peut le relancer sans danger : il ne touche pas aux films déjà copiés.
# Pour mettre à jour seulement la copie des DVD, sans toucher à Jellyfin :  … | bash -s -- copie
set -euo pipefail
SOURCE="${DVD_SOURCE:-https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/dvd}"
FILMS="/mnt/films"

if [[ "$(id -u)" = "0" ]]; then echo "❌ Lance ce script avec ton utilisateur normal, pas avec sudo." >&2; exit 1; fi
if ! mountpoint -q "$FILMS"; then echo "❌ Le disque des films n'est pas branché sur $FILMS. Je n'ai rien changé." >&2; exit 1; fi

installer_copie() {
  TEMP=$(mktemp -d)
  trap 'rm -rf "$TEMP"' EXIT
  for f in copie-dvd.py copie-dvd.service conversion-dvd.service conversion-dvd.path; do
    curl -fsSL "$SOURCE/$f" -o "$TEMP/$f"
  done
  sudo install -m 755 "$TEMP/copie-dvd.py" /usr/local/bin/copie-dvd
  sudo install -m 644 "$TEMP/copie-dvd.service" "$TEMP/conversion-dvd.service" "$TEMP/conversion-dvd.path" /etc/systemd/system/
  # Mettre un disque part la copie. « auto » vérifie d'abord qu'il n'est pas déjà copié. Le bouton du panneau marche encore.
  sudo rm -f /run/systemd/system/copie-dvd.service.d/pause.conf
  cat > "$TEMP/99-copie-dvd.rules" <<'REGLE'
ACTION=="add|change", SUBSYSTEM=="block", KERNEL=="sr0", ENV{ID_CDROM_MEDIA}=="1", ENV{ID_FS_TYPE}!="", RUN+="/usr/bin/systemd-run --no-block --collect --quiet /usr/local/bin/copie-dvd auto"
REGLE
  sudo install -m 644 "$TEMP/99-copie-dvd.rules" /etc/udev/rules.d/
  sudo systemctl daemon-reload
  sudo systemctl enable -q conversion-dvd.path
  sudo systemctl restart conversion-dvd.path   # n'arrête pas une conversion en cours
  sudo udevadm control --reload
  # Le panneau n'est pas root : il peut ouvrir et fermer le tiroir (groupe cdrom), démarrer cette copie, et effacer un film
  # rangé dans le disque des films (copie-dvd vérifie le chemin), rien d'autre
  MOI="$(id -un)"
  sudo usermod -aG cdrom "$MOI"
  echo "$MOI ALL=(root) NOPASSWD: /usr/bin/systemctl start --no-block copie-dvd.service, /usr/local/bin/copie-dvd supprimer" > "$TEMP/sudoers"
  sudo visudo -cqf "$TEMP/sudoers"
  sudo install -m 440 "$TEMP/sudoers" /etc/sudoers.d/copie-dvd
  # Le panneau prend sa nouvelle version et ses nouveaux droits en redémarrant
  if systemctl cat panneau.service >/dev/null 2>&1; then sudo systemctl restart panneau; fi
}

if [[ "${1:-}" = "copie" ]]; then
  installer_copie
  echo "✔ C'est prêt! Sur l'iPad : Maison, puis DVD."
  exit 0
fi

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
if [[ -f /etc/systemd/system/mnt-films.mount ]] || findmnt --fstab --target "$FILMS" -n -o TARGET 2>/dev/null | grep -qx "$FILMS"; then
  echo "   Déjà branché au démarrage"
else
  UUID_FILMS=$(findmnt -n -o UUID "$FILMS")
  sudo cp /etc/fstab /etc/fstab.avant-dvd
  echo "UUID=$UUID_FILMS $FILMS ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab >/dev/null
  echo "   Il sera maintenant branché à chaque démarrage"
fi

echo "▶ 4/5 Copie des DVD"
installer_copie

echo "▶ 5/5 Vérification"
if sudo ufw status 2>/dev/null | grep -q "Status: active"; then sudo ufw allow 8096/tcp >/dev/null && echo "   Port 8096 ouvert"; fi
sudo systemctl enable -q --now jellyfin
for _ in $(seq 60); do
  if curl -fs -m 3 http://127.0.0.1:8096/health >/dev/null; then
    IP=$(hostname -I | awk '{print $1}')
    echo
    echo "✔ Installé! Sur ton Mac, dans Safari, tape cette adresse pour créer ton compte Jellyfin :  $IP:8096"
    echo "  Pour copier un DVD : mets-le dans la tour. Pour suivre : sur l'iPad, Maison, puis DVD."
    exit 0
  fi
  sleep 2
done
echo "❌ Jellyfin ne répond pas. Envoie-moi ce que ça affiche :  journalctl -u jellyfin -n 50" >&2
exit 1
