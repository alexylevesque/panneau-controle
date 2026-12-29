#!/bin/bash
# Installe la lecture de la santé des disques sur la Z200, pour la page Disques du panneau.
# À lancer sur la Z200 (en SSH), avec ton utilisateur normal (pas root) :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-disques.sh | bash
# On peut le relancer sans danger. Il lit seulement : rien n'est changé sur les disques, et rien n'est redémarré.
set -euo pipefail
SOURCE="${DISQUES_SOURCE:-https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/disques}"

if [[ "$(id -u)" = "0" ]]; then echo "❌ Lance ce script avec ton utilisateur normal, pas avec sudo." >&2; exit 1; fi

TEMP=$(mktemp -d)
trap 'rm -rf "$TEMP"' EXIT
for f in sante-disques.py sante-disques.service sante-disques.timer; do
  curl -fsSL --retry 5 --retry-all-errors --retry-delay 5 "$SOURCE/$f" -o "$TEMP/$f"
done

echo "▶ Installation (ton mot de passe peut être demandé)"
if [[ ! -x /usr/sbin/smartctl ]]; then
  sudo apt-get update -qq
  # NEEDRESTART_MODE=l : Ubuntu ne redémarre aucun autre service après l'installation
  sudo env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y -qq --no-install-recommends smartmontools < /dev/null
fi
sudo install -m 755 "$TEMP/sante-disques.py" /usr/local/bin/sante-disques
sudo install -m 644 "$TEMP/sante-disques.service" "$TEMP/sante-disques.timer" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable -q sante-disques.timer
sudo systemctl restart sante-disques.timer
sudo systemctl start sante-disques.service

N=$(python3 -Ic 'import json; print(len(json.load(open("/run/sante-disques/sante.json"))["disques"]))')
echo
if [[ "$N" = "0" ]]; then
  echo "❌ Aucun disque ne donne sa santé. Envoie-moi ce que montre :  sudo smartctl --scan" >&2
  exit 1
fi
echo "✔ C'est prêt! Santé lue sur $N disque(s). Ouvre la page Disques du panneau."
