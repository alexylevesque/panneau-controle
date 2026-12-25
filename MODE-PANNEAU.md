# Mode panneau — Galaxy Tab A (SM-T580, Android 6)

But : quand tu prends la tablette, il n'y a **que le panneau**, en plein écran, et ça répond vite.

Fais les étapes dans l'ordre. Compte environ 30 minutes.

> Sur Android 6, les menus Samsung s'appellent un peu différemment. Si tu ne trouves pas un menu,
> appuie sur **RECHERCHER** en haut des Paramètres et tape le mot en gras.

---

## Étape 1 — Démarrage automatique du panneau (2 min)

Dans **Termux** :

1. **CTRL** puis **c** pour arrêter le panneau.
2. Tape une ligne à la fois :
   ```
   git pull
   sh installer-auto.sh
   ```
   Tu dois voir `OK!`.
3. Pour tester : dans la notification Termux, appuie sur **Exit**, puis rouvre Termux.
   Le panneau doit repartir tout seul (« Panneau prêt ! »).

À partir de maintenant, **ouvrir Termux = démarrer le panneau**. Si tu l'ouvres alors qu'il roule déjà,
il te le dit et ne fait rien de plus.

Tu peux glisser Termux hors des applis récentes sans crainte : il continue de rouler en arrière-plan
(c'est la notification « Termux » qui le garde en vie). Le seul moyen de l'arrêter, c'est **Exit** dans cette notification.

---

## Étape 2 — Fully Kiosk Browser (la page en plein écran) (10 min)

Fully Kiosk remplace Chrome : il ouvre le panneau en plein écran, sans barre d'adresse, et le recharge tout seul.

1. Play Store > installe **Fully Kiosk Browser**.
2. Ouvre-le. Comme **Start URL**, mets exactement :
   ```
   http://127.0.0.1:8080
   ```
3. Ouvre ses réglages : glisse depuis le **bord gauche** de l'écran > **Settings**. Règle :

| Menu | Réglage | Mets |
|---|---|---|
| Web Content Settings | Start URL | `http://127.0.0.1:8080` |
| Web Auto Reload | Auto Reload on Network Reconnect | ✅ |
| Web Auto Reload | Auto Reload after Page Error | ✅ (10 secondes) |
| Web Zoom and Scaling | Enable Zoom | ❌ |
| Web Browsing Settings | Enable Pull to Refresh | ❌ |
| Toolbars and Appearance | Show Status Bar / Show Navigation Bar | ❌ |
| Device Management | Keep Screen On | ✅ |
| Device Management | Launch on Boot | ✅ |
| Device Management | Screen Brightness | 100 (échelle de 0 à 255; vide = luminosité d'Android) |

### Écran d'accueil (optionnel)

Sur cette tablette, Fully Kiosk n'apparaît comme écran d'accueil que si son **Kiosk Mode** est activé,
et c'est une fonction de la version **Plus** (payante). Sans ça, ce n'est pas grave :
Fully reste ouvert par-dessus tout, garde l'écran allumé et se lance au démarrage.
Si tu sors du panneau par erreur, rouvre simplement l'icône **Fully Kiosk**.

---

## Étape 3 — Ménage des applis (le plus gros gain de vitesse) (10 min)

Paramètres > **Applications** > **Gestionnaire d'applications**.
Pour chaque appli inutile : appuie dessus > **Désinstaller**, ou **Désactiver** si Désinstaller n'existe pas.

À enlever : Facebook, jeux, Microsoft (Word, Excel, OneDrive, Skype), Samsung Notes / S Note,
S Health, Samsung Music, Samsung Vidéo, Galaxy Apps, Dropbox, Hancom, Smart Manager si tu veux,
Google Play Musique / Films / Livres, Google+, Hangouts, Duo, Gmail (si tu ne t'en sers pas ici).

**À garder** : Termux, Fully Kiosk Browser, Chrome, Play Store, Services Google Play, Paramètres,
**Android System WebView** (Fully Kiosk en a besoin), Clavier Samsung.

Ensuite : Play Store > ☰ > **Mes applis et jeux** > mets à jour **Android System WebView** et **Fully Kiosk**.
Une WebView à jour = page plus rapide.

---

## Étape 4 — Animations et écran allumé (3 min)

1. Paramètres > **À propos de l'appareil** > **Informations sur le logiciel** > tape **7 fois** sur **Numéro de version**.
2. Paramètres > **Options de développement** :

| Réglage | Mets |
|---|---|
| **Échelle animation fenêtres** | Animation désactivée |
| **Échelle animation transitions** | Animation désactivée |
| **Échelle durée animation** | Animation désactivée |
| **Rester activé** | ✅ (écran toujours allumé pendant la charge) |
| **Limite processus en arrière-plan** | Limite standard (**ne touche pas**, sinon le panneau s'arrête) |

---

## Étape 5 — Pile (3 min)

1. Paramètres > **Pile** > **Mode économie d'énergie** : ❌ désactivé.
2. Paramètres > **Pile** > **Optimisation de la pile** (ou Utilisation de la pile > Plus > Optimiser) :
   choisis « Toutes les applis », puis mets **Termux** et **Fully Kiosk** à **Ne pas optimiser**.
3. Paramètres > **Pile** > **Applications en veille** (si présent) : retire Termux et Fully Kiosk.

**Protéger la pile** (pas d'option automatique sur cette tablette) :
- Le mieux : brancher le chargeur sur une **prise intelligente** qui coupe le courant 2 à 3 h par nuit.
- Sinon : une fois par semaine, débranche jusqu'à ~30 %, puis rebranche.
- Si l'arrière de la tablette se met à **bomber**, débranche-la et arrête de l'utiliser.

---

## Étape 6 — Écran et le reste (3 min)

- Paramètres > **Affichage** : Luminosité ~40 %, **Luminosité auto** ❌, **Mise en veille de l'écran** : 10 minutes (Fully garde l'écran allumé de toute façon).
- Paramètres > **Écran verr. et sécurité** > **Type de verrouillage** : **Aucun**.
- Paramètres > **Écran verr. et sécurité** > **Sources inconnues** : ❌ (on n'en a plus besoin).
- Paramètres > **Notifications** : coupe les notifications de toutes les applis.
- Paramètres > **Sons et vibrations** : **Muet**.
- Paramètres > **Connexions** > **Bluetooth** ❌, **Localisation** ❌.
- Paramètres > **Connexions** > **Wi-Fi** > **PLUS** > **Avancé** > **Garder le Wi-Fi activé en veille** : **Toujours**.
- Play Store > ☰ > Paramètres > **Mise à jour automatique des applis** : **Ne pas mettre à jour automatiquement**.

---

## Si la tablette redémarre

Après un redémarrage (rare, vu qu'elle reste branchée), le panneau ne repart pas tout seul. Fais juste ça :

1. Fully Kiosk s'ouvre et affiche une erreur. C'est normal : le panneau n'est pas encore lancé.
2. Appuie sur le bouton **Accueil** (le bouton physique du milieu) : tu arrives sur l'écran Samsung.
3. Ouvre l'appli **Termux**. Attends « Panneau prêt ! ». Tu n'as rien à taper.
4. Retourne à l'accueil et ouvre l'appli **Fully Kiosk**. Le panneau s'affiche.

Comme la tablette reste toujours branchée, ça ne devrait arriver que rarement.

---

## Mises à jour du panneau

Onglet **Réglages** (en bas) > **🔄 Mettre à jour**. C'est tout.

---

## Luminosité, écran noir la nuit, pile et chaleur

Tout se règle dans **Réglages > Écran** (luminosité selon l'heure, écran noir la nuit) et **Réglages > Tablette** (pile, chaleur, alerte).

- Le panneau baisse la luminosité le soir et la nuit, et rend l'écran tout noir la nuit (21 h à 6 h par défaut). Touche l'écran pour le rallumer.
- Si la pile chauffe trop, une alerte apparaît en haut et la luminosité baisse toute seule pour aider à refroidir.
- **Fully Kiosk Plus** : Settings > **Advanced Web Settings** > **Enable JavaScript Interface** ✅. C'est le seul réglage à faire à la main.
  Le panneau règle ensuite Fully tout seul (redémarrage s'il plante, démarrage avec la tablette, écran toujours allumé, détection de mouvement)
  et règle la vraie lumière de l'écran. Tout est dans **Réglages > Tablette > Fully Kiosk** : voix, réveil quand tu t'approches,
  vrai écran éteint la nuit, « Remettre les bons réglages de Fully », « Redémarrer Fully ».
  La première fois, Fully peut demander la permission d'utiliser la caméra : réponds **Autoriser**.
  Sans Fully Plus, le panneau assombrit l'image avec un voile noir : ça marche aussi, mais la lumière derrière reste allumée.

### Si la voix ne parle pas

1. Paramètres > **Langue et saisie** > **Synthèse vocale** (ou « Options de synthèse vocale »).
2. **Moteur préféré** : choisis **Synthèse vocale Google** (ou Samsung). S'il n'y en a aucun, ouvre le Play Store,
   installe **Speech Services by Google** (« Services de reconnaissance vocale de Google »), puis reviens ici.
3. Touche l'engrenage ⚙ à côté du moteur > **Installer les données vocales** > **Français (Canada)** ou **Français (France)**.
4. **Langue** : Français. Appuie sur **Écouter un exemple** : tu dois entendre une voix.
5. Si tu avais désactivé une appli « Synthèse vocale » pendant le ménage (étape 3), réactive-la.
6. Retourne au panneau > Réglages > Tablette > **Essayer la voix**. La ligne sous le bouton dit ce qui se passe.

### Si le mouvement ne réveille pas l'écran

Dans le panneau : Réglages > Tablette > **Tester le mouvement**. La ligne sous le bouton dit ce qui ne va pas.

1. Paramètres Android > **Applications** > **Fully Kiosk Browser** > **Autorisations** > **Appareil photo** ✅.
2. Dans Fully (glisse depuis le bord gauche > Settings) > **Motion Detection (PLUS)** > **Enable Visual Motion Detection** ✅.
   S'il demande la caméra, réponds **Autoriser**.
3. Redémarre Fully (Réglages > Tablette > Redémarrer Fully Kiosk), puis refais le test.

---

## Commande vocale « Hey Pablo »

Dis **« Hey Pablo »**, puis ce que tu veux, dans tes mots : « Hey Pablo, il fait noir ici », « Hey Pablo, mets ça moins fort »,
« Hey Pablo, combien de temps il reste à l'impression ? ». L'IA (Gemini) regarde l'état du panneau et fait le plus probable.
Le « hey » est obligatoire : « Pablo » tout seul ne compte pas. Tu peux aussi dire « Hey Pablo » tout seul, attendre la bulle « Je t'écoute… », puis parler.

**Plusieurs ordres d'un coup** : « éteins la lumière, ferme la télé et mets de la musique ».

**Le son** : « mets le son à 75 % » ou « baisse le son » règle le volume de l'iPhone, même si tu dis « le JBL ».
La musique du cell baisse quand tu parles à Pablo, puis remonte au même volume.

**Mémoire** : « souviens-toi que mes clés sont dans le tiroir », puis plus tard « où sont mes clés ? ». Il peut aussi oublier.
La liste est dans Réglages > Tablette > **Mémoire**, gardée sur la Z200 (`memoire.json`) et envoyée à Gemini avec chaque demande.

- La tablette envoie seulement le son : c'est la **Z200** qui reconnaît « Hey Pablo ». Rien ne sort de la maison avant.
- Une fois « Hey Pablo » entendu, ta phrase (avec les 2 secondes d'avant) et l'état du panneau vont à Gemini (gratuit, avec la clé de la section IA). Le texte de tes messages n'est jamais envoyé.
- Il demande une confirmation avant de redémarrer Internet, d'éteindre un Mac, de couper une prise importante ou d'annuler une impression.
  Réponds « Hey Pablo, oui ».

1. Panneau > Réglages > Système > **Mettre à jour**.
2. Sur la tablette, ouvre **Pont iPhone** et touche **Mettre à jour** (version 3.7). Réponds **Autoriser** pour le micro s'il le demande.
3. La première fois, la Z200 télécharge ce qu'il faut (environ 25 Mo).
4. Panneau > Réglages > Tablette > **Commande vocale « Hey Pablo »** > **Apprendre** (Ma voix) : dis « Hey Pablo » 5 fois, de ta place habituelle et à ta vitesse, puis « Hey » tout seul 3 fois (pour qu'il l'ignore).
   C'est obligatoire : tant que ce n'est pas fait, seul « Hey Jarvis » marche. Ensuite, il s'améliore chaque fois qu'il te comprend bien.
   Le panneau garde seulement des chiffres qui décrivent le mot, jamais le son.
5. L'**État** doit dire « J'écoute « Hey Pablo » ». Fais le **Test d'écoute** ; s'il ne t'entend pas, mets la **Sensibilité** à Haute.

S'il parle tout seul : Réglages > Tablette > **Derniers réveils** montre ce qu'il a cru entendre, et s'il l'a ignoré.

Pour arrêter d'écouter : décoche **Écouter « Hey Pablo »**. Le micro se ferme tout de suite.

---

## Le son dans le Google Home

Ce que le panneau dit (alertes, appels, réponses de Pablo) et le son des vidéos de la section **Photos** peuvent sortir de ton Google Home.

1. Branche le Google Home sur le **même Wi-Fi** que la Z200.
2. Panneau > Réglages > Système > **Mettre à jour**.
3. Réglages > Tablette > **Haut-parleur Google Home** > **Chercher**, puis touche le tien.
4. La première fois, la Z200 télécharge la voix (environ 350 Mo pour Pablo). Quand c'est écrit **Prêt**, touche **Essayer la voix**.

- **Voix** : Pablo (français avec un accent mexicain, environ 350 Mo) ou Femme (environ 80 Mo, plus rapide). Chaque voix s'installe toute seule la première fois. La ligne sous le haut-parleur dit en combien de temps la dernière phrase a été préparée.
- Le volume se règle avec **Volume du Google Home**, ou en disant « Hey Pablo, parle plus fort » ou « mets ton son à 40 % ».
- **Imprimante 3D** : Pablo dit quand l'impression est finie, arrêtée ou en pause (avec la cause), quand il va manquer de filament et quand l'IA voit un raté. Il se tait pendant les heures de l'écran noir.
- S'il joue déjà de la musique ou s'il est débranché, c'est la tablette qui parle : ta musique n'est jamais coupée.
- **Vidéos** : l'image reste sur la tablette et suit le son. S'il reste un petit décalage, ajuste **Son des vidéos** avec + et −.
- La musique de ton iPhone ne passe pas par le panneau : elle continue de sortir d'où tu l'as choisie sur l'iPhone.
- Le panneau vérifie la connexion avant chaque phrase et se reconnecte tout seul. Les 10 derniers problèmes sont dans `http://192.168.2.99:8080/api/sortie/status`.
- La voix est fabriquée sur la Z200 : le texte de tes alertes ne sort pas de la maison.
- « Il manque bzip2 » : sur la Z200, tape `sudo apt install bzip2`, puis choisis le haut-parleur à nouveau.

---

## Réveil Pablo

Quand l'alarme de ton iPhone sonne, la lumière s'allume à fond et une chanson part. Ensuite, Pablo dit l'heure et la météo. Voir **GUIDE-REVEIL.md**.
