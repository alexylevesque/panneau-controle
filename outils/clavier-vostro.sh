#!/bin/bash
# Dell Vostro 1510 sous Mint : fait marcher le clavier et le pavé tactile à chaque démarrage.
#   bash clavier.sh           ajoute les options i8042 au démarrage
#   bash clavier.sh annuler   les enlève
set -euo pipefail
REGLAGE="/etc/default/grub.d/90-clavier-vostro.cfg"
OPTIONS="i8042.reset i8042.nomux i8042.nopnp i8042.noloop"

if [[ "${1:-}" == "annuler" ]]; then
  sudo rm -f "$REGLAGE"
  sudo update-grub
  echo "✔ Les options sont enlevées. Redémarre le laptop."
  exit 0
fi

if [[ -d /rofs || -d /run/live ]]; then
  echo "✘ Mint roule encore depuis la clé. Installe-le, redémarre sans la clé de Mint, puis recommence."
  exit 1
fi
sudo mkdir -p "${REGLAGE%/*}"
echo "GRUB_CMDLINE_LINUX=\"\$GRUB_CMDLINE_LINUX $OPTIONS\"" | sudo tee "$REGLAGE" > /dev/null
sudo update-grub
if ! sudo grep -q "$OPTIONS" /boot/grub/grub.cfg; then
  echo "✘ Le réglage n'a pas été pris. Prends une photo de l'écran."
  exit 1
fi
echo
echo "✔ C'est réglé. Redémarre le laptop, puis essaie son clavier et son pavé."
echo "  Si c'est pire qu'avant : bash clavier.sh annuler"
