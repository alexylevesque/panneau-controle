# Le panneau sur la Z200

Avant, le panneau roulait sur la tablette, dans Termux. Maintenant il roule sur la **Z200** (Ubuntu Server).
La tablette devient juste un écran : **Fully Kiosk** pour afficher le panneau, et **Pont iPhone** pour le Bluetooth
avec l'iPhone. Termux ne sert plus, sauf une dernière fois pour déménager tes données.

Compte environ 15 minutes. Fais les étapes dans l'ordre.

---

## Étape 1 — Garder la même adresse pour la Z200 (3 min)

Fully Kiosk, l'iPhone, le Mac et la télé vont tous chercher le panneau à **192.168.2.99**. Si la box donne une autre
adresse à la Z200 un jour, plus rien ne marche. On la réserve :

1. Sur le Mac, ouvre la page de ta box (souvent **http://192.168.2.1**) et connecte-toi.
2. Cherche **DHCP**, **Réservation d'adresse** ou **Adresse IP statique**.
3. Choisis l'appareil **z200** (ou celui à 192.168.2.99) et réserve **192.168.2.99**.

## Étape 2 — Installer le panneau sur la Z200 (5 min)

Sur le Mac, dans **Terminal** :

```
ssh alexy@192.168.2.99
```

Puis, une fois connecté à la Z200 :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer.sh | bash
```

Ton mot de passe de la Z200 est demandé une fois. À la fin, tu vois « ✔ Installé! » et **2 lignes à coller
dans Termux**, avec un code de 6 chiffres. Garde-les.

Le panneau démarre maintenant tout seul avec la Z200 et redémarre s'il plante.
Le bouton **Réglages › Mettre à jour** marche comme avant.

## Étape 3 — Déménager tes données de la tablette (2 min)

Sur la tablette, ouvre **Termux** et colle les 2 lignes affichées à l'étape 2. Ça ressemble à :

```
git pull
node migrer.js 192.168.2.99 123456
```

Ça envoie à la Z200 tes réglages, la clé de la Fire TV, tes conversations IA, l'imprimante, les prises, l'accueil, etc.
Moins d'une minute après, **Fully Kiosk se rebranche tout seul** sur `http://192.168.2.99:8080`.

## Étape 4 — Pont iPhone (2 min)

1. Ouvre l'appli **Pont iPhone** sur la tablette et touche **Mettre à jour** (version 3.6).
2. Dans **Adresse du panneau**, écris `192.168.2.99` et touche **OK**. Tu dois voir « ✔ le panneau répond ».

## Étape 5 — Le Mac et la télé (3 min)

- **Mac** : dans Terminal, colle `curl -s http://192.168.2.99:8080/mac/installer.sh | bash`
- **Karaoké sur la télé (Pont Télé)** : relance l'installateur comme avant :
  `bash -c "$(curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/vega/installer-pont-tele.sh)"`

## Étape 6 — Ménage sur la tablette

Quand tout marche depuis quelques jours, tu peux **désinstaller Termux** (et Termux:Boot / Termux:API).
Garde **Fully Kiosk** et **Pont iPhone**.

---

## Nouveautés avec la Z200

- **Appareils › Z200** : processeur, mémoire, chaleur, ventilateurs, disques, connexion et débit réseau, en direct.
  Il y a aussi un **Terminal**, protégé par un code que tu choisis la première fois.
- **Photos** (et vidéos : la Z200 en fait une version légère 720p que la tablette peut lire) : une nouvelle section qui montre le dossier `~/Photos` de la Z200, protégée par un mot de passe.
  Tu peux y créer des dossiers et ajouter des photos (même depuis Safari sur l'iPhone : ouvre `http://192.168.2.99:8080`).
- **Musique** : les dossiers de `/mnt/musique` avec leurs pochettes, comme une clé USB. Deux sections : « Artistes » (les chansons seules, avec Solo, Rebassed et Humour en premier) et « Albums ». Tu entres dans un dossier, tu regardes, tu ressors. Rien n'est joué ni changé. Le bouton « Rebasser » ouvre la machine à rebasser (voir GUIDE-MUSIQUE.md).
- **Disques** : l'espace libre, et la santé de chaque disque de la tour (chaleur, âge, secteurs abîmés). Un nouveau disque apparaît tout seul.
  Si un disque commence à lâcher ou disparaît, un point s'allume dans le menu et tu reçois une notification Pushover.
  Pour lire la santé, colle une fois sur la Z200 (rien n'est redémarré, et rien n'est changé sur les disques) :
  `curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-disques.sh | bash`

## Si quelque chose ne marche pas

Sur la Z200 (en SSH) :

```
systemctl status panneau          # est-ce qu'il roule?
journalctl -u panneau -n 50       # les derniers messages
sudo systemctl restart panneau    # le relancer
```
