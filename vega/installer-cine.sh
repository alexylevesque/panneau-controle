#!/bin/bash
# Compile « Ciné », notre app de films, et l'installe sur la Fire TV (Vega OS).
# À lancer sur le Mac où Pont Télé a déjà été installé, dans le terminal de PyCharm (il a la permission « Réseau local ») :
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/vega/installer-cine.sh)"
# À faire une seule fois : les améliorations de l'app arrivent ensuite par le panneau de la Z200.
exec </dev/null   # aucune commande ne doit lire la suite du script au clavier
set -euo pipefail
PROJET="$HOME/cine-tele"
SOURCE="${CINE_SOURCE:-https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/vega/cine}"
FIRETV="${TELE:-192.168.2.200:5555}"
APPLI="com.alexy.cine.main"

rater() { echo "❌ $1" >&2; exit 1; }

# shellcheck disable=SC1091
if [[ -f "$HOME/vega/env" ]]; then set +u; source "$HOME/vega/env"; set -u; fi
command -v vega >/dev/null || rater "L'outil « vega » est introuvable. Lance ce script sur le Mac où Pont Télé a été installé."

echo "▶ 1/4 Projet"
if [[ ! -f "$PROJET/package.json" ]]; then
  (cd "$HOME" && vega project generate --template helloWorld --name "Cine" --packageId "com.alexy.cine" --outputDir "cine-tele")
fi
cd "$PROJET"
[[ -f src/App.tsx && -f manifest.toml ]] || rater "Le projet créé par Vega n'a pas la forme attendue."
grep -q "$APPLI" manifest.toml || rater "Le projet créé par Vega n'a pas le bon nom d'appli."

echo "▶ 2/4 Code de l'app"
TEMP=$(mktemp -d)
for f in App.tsx LecteurTele.tsx manifeste.toml icone.png; do curl -fsSL "$SOURCE/$f" -o "$TEMP/$f"; done
cp "$TEMP/App.tsx" "$TEMP/LecteurTele.tsx" src/
mkdir -p assets/image
cp "$TEMP/icone.png" assets/image/icone.png
# On repart toujours du manifeste d'origine, pour pouvoir relancer le script
[[ -f manifest.origine.toml ]] || { vega project update-manifest --os-min 2.0 --os-version 2.0 || true; cp manifest.toml manifest.origine.toml; }
{
  grep -v '^icon *=' manifest.origine.toml | awk '/^title *=/ && !fait { print "title = \"Ciné\""; print "icon = \"@image/icone.png\""; fait = 1; next } { print }'
  cat "$TEMP/manifeste.toml"
} > manifest.toml

echo "▶ 3/4 Compilation (quelques minutes la première fois)"
npm install --ignore-scripts --no-fund --no-audit
npm install --ignore-scripts --no-fund --no-audit "@amazon-devices/webview@~4.0.5" "@amazon-devices/react-native-w3cmedia@~2.3.5"
if command -v watchman >/dev/null; then watchman watch-del "$PROJET" >/dev/null 2>&1 || true; fi
DEBUT="$TEMP/debut"; touch "$DEBUT"
npm run build:app
# Seulement un paquet fait à l'instant, pour ne jamais réinstaller un vieux
PAQUET=$(find build -name '*_armv7.vpkg' -newer "$DEBUT" | head -1)
[[ -n "$PAQUET" ]] || rater "La compilation n'a pas donné d'app. Envoie-moi une capture de ce qui est écrit plus haut."

echo "▶ 4/4 Installation sur la télé"
export VEGA_SERIAL="$FIRETV"
# Le serveur vda reste ouvert entre deux essais et garde les permissions du terminal qui l'a lancé.
# Parti d'un terminal sans « Réseau local », il répond « No route to host » partout : on le repart d'ici.
vega exec vda kill-server >/dev/null 2>&1 || true
vega exec vda connect "$FIRETV" || true
vega device install-app -d "$FIRETV" --packagePath "$PAQUET" || rater "L'app est compilée, mais la télé ne l'a pas prise. Allume la télé et vérifie que PyCharm est coché dans Réglages Système > Confidentialité et sécurité > Réseau local. Ensuite, relance la même commande dans le terminal de PyCharm."
vega device terminate-app -d "$FIRETV" --appName "$APPLI" >/dev/null 2>&1 || true
sleep 2
vega device launch-app -d "$FIRETV" --appName "$APPLI" || rater "Ciné est installée, mais ne s'ouvre pas toute seule. Ouvre-la avec la télécommande."
echo "✅ Ciné est installée et ouverte sur la télé."
