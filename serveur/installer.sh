#!/bin/bash
# Installe le panneau de contrôle sur un serveur Ubuntu (ex. la Z200) et le fait rouler tout le temps.
# À lancer sur le serveur (en SSH), avec ton utilisateur normal (pas root) :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer.sh | bash
# Le panneau démarre avec le serveur, redémarre seul s'il plante, et se met à jour avec le bouton « Mettre à jour ».
set -e
DEPOT="https://github.com/alexylevesque/panneau-controle.git"
DIR="$HOME/panneau-controle"
MOI="$(id -un)"

if [ "$(id -u)" = "0" ]; then echo "❌ Lance ce script avec ton utilisateur normal, pas avec sudo."; exit 1; fi

echo "▶ 1/5 Logiciels (ton mot de passe peut être demandé)"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git curl bzip2 nodejs imagemagick ffmpeg lm-sensors < /dev/null
# Node 18 ou plus est requis
NV=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$NV" -lt 18 ]; then
  echo "   Node $NV est trop vieux, installation de Node 22…"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - >/dev/null
  sudo apt-get install -y -qq nodejs < /dev/null
fi
echo "   Node $(node -v)"
# La caméra de la porte (USB) : le panneau a le droit de la lire
sudo usermod -aG video "$MOI"
# Capteurs de chaleur et de ventilateurs (coretemp, etc.)
sudo sensors-detect --auto >/dev/null 2>&1 || true
sudo modprobe coretemp 2>/dev/null || true

echo "▶ 2/5 Code du panneau"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull -q --ff-only; else git clone -q "$DEPOT" "$DIR"; fi
cd "$DIR"
[ -f config.json ] || cp config.example.json config.json
mkdir -p "$HOME/Photos"

echo "▶ 3/5 Service (démarre avec le serveur, redémarre s'il plante)"
sudo tee /etc/systemd/system/panneau.service >/dev/null <<UNIT
[Unit]
Description=Panneau de contrôle
After=network-online.target
Wants=network-online.target

[Service]
User=$MOI
WorkingDirectory=$DIR
Environment=HOME=$HOME
ExecStartPre=-/usr/bin/git pull -q --ff-only
ExecStart=$(command -v node) server.js
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable -q panneau
sudo systemctl restart panneau

echo "▶ 4/5 Pare-feu"
if sudo ufw status 2>/dev/null | grep -q "Status: active"; then sudo ufw allow 8080/tcp >/dev/null && echo "   Port 8080 ouvert"; else echo "   Pas de pare-feu actif"; fi

echo "▶ 5/5 Code de déménagement (pour envoyer les données de la tablette)"
CODE=$(od -An -N4 -tu4 /dev/urandom | tr -d ' ' | cut -c1-6)
echo "$CODE" > "$DIR/import-code.txt"
chmod 600 "$DIR/import-code.txt"

sleep 3
IP=$(hostname -I | awk '{print $1}')
if curl -fs -m 5 "http://127.0.0.1:8080/api/plugins" >/dev/null; then
  echo
  echo "✔ Installé! Le panneau roule sur http://$IP:8080"
  echo
  echo "Sur la tablette, dans Termux, colle ces 2 lignes pour déménager tes données :"
  echo "   git pull"
  echo "   node migrer.js $IP $CODE"
  echo
else
  echo "❌ Le panneau ne répond pas. Regarde ce qui se passe avec :  journalctl -u panneau -n 50"
  exit 1
fi
