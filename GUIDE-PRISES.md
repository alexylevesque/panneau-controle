# Brancher tes barres Geeni au panneau (Maison > Prises)

Sur le panneau, **Maison > Prises** allume et éteint chaque prise de tes barres Geeni, une par une ou toute la barre d'un coup.
Tu peux donner un nom à chaque prise (« Mac mini », « Lampe »…).

**Temps : environ 10 minutes.** Il te faut ton iPhone et la tablette.

> **Pourquoi Smart Life et pas Geeni?** Les barres Geeni sont fabriquées sur la plateforme **Tuya**. L'appli Geeni ne laisse
> aucun autre appareil les contrôler. L'appli **Smart Life** est l'appli officielle de Tuya : elle accepte les barres Geeni et
> laisse le panneau s'y connecter avec un simple code QR. Tu n'as pas besoin de compte développeur.

---

## 1. Installer Smart Life sur l'iPhone

1. App Store : cherche **Smart Life - Smart Living** (l'icône orange avec une maison). Installe-la.
2. Ouvre-la et **crée un compte** (ton courriel + un code reçu par courriel). Pays : **Canada**.
3. Accepte les autorisations : **Bluetooth**, **Réseau local** et **Localisation**. Elles servent à trouver les barres.

## 2. Ajouter les barres dans Smart Life

> Si tu les as déjà ajoutées dans l'appli **Geeni** : ouvre Geeni, touche la barre > crayon ✏️ ou ⋯ en haut à droite >
> **Supprimer l'appareil**. Une barre ne peut être que dans une seule appli à la fois.

1. Branche la barre dans le mur.
2. Mets-la en **mode jumelage** : garde le **bouton d'alimentation de la barre** enfoncé environ **5 secondes**, jusqu'à ce que
   la lumière **clignote vite**.
3. Dans Smart Life, touche **+** en haut à droite > **Ajouter un appareil**.
   - Souvent, la barre apparaît toute seule en haut (« Appareil découvert »). Touche **Ajouter**.
   - Sinon : **Électricien** (ou « Électrique ») > **Multiprise (Wi-Fi)**, puis suis l'appli.
4. Choisis **ton Wi-Fi 2,4 GHz** (le même que la tablette) et entre son mot de passe. Les barres ne voient pas le 5 GHz.
5. Attends la fin (environ 1 minute). Donne un nom à la barre, par exemple **Barre bureau**.
6. Recommence pour l'autre barre.

Vérifie dans Smart Life que tu peux allumer et éteindre une prise. Si ça marche là, ça va marcher sur le panneau.

> **La barre refuse de s'ajouter?** Garde le bouton enfoncé encore 5 secondes de plus : la lumière clignote **lentement**
> (mode « AP »). Dans Smart Life, en haut à droite de l'écran d'ajout, choisis **Mode AP** (ou « Autre mode ») et suis l'appli.

## 3. Trouver ton « code utilisateur » Smart Life

Dans Smart Life : onglet **Moi** (en bas à droite) > roue ⚙️ en haut à droite > **Compte et sécurité** >
**Code utilisateur** (tout en bas). C'est un petit code de lettres et de chiffres. Garde l'écran ouvert.

## 4. Connecter le panneau

1. Sur la tablette : **Maison** > tuile **Prises**. La fenêtre « Connecter tes prises » s'ouvre.
2. Tape le **code utilisateur**, puis **Continuer**. Un code QR apparaît.
3. Sur l'iPhone, dans Smart Life : onglet **Accueil** > **+** en haut à droite > **Scanner**. Vise le code QR de la tablette.
4. Touche **Confirmer** (ou **Autoriser la connexion**) dans l'appli.
5. Sur la tablette : « Prises connectées ✓ ». Tes barres apparaissent.

Le code QR est bon 3 minutes. S'il expire, touche **Continuer** de nouveau.

## 5. Nommer les prises

Touche **le nom** d'une prise (« Prise 1 ») pour écrire ce qui est branché dessus. Touche **le nom de la barre** pour la renommer.
Touche **l'interrupteur** pour allumer ou éteindre.

Les noms restent sur la tablette. Les prises se rafraîchissent toutes seules : si tu changes quelque chose dans Smart Life
ou avec le bouton de la barre, le panneau le voit en quelques secondes.

---

## Rallumer le Mac mini avec une prise

Le Mac mini peut démarrer tout seul quand le courant revient. Il faut l'activer une fois :

1. Sur le Mac mini : menu  > **Réglages Système** > **Énergie**.
2. Active **Démarrer automatiquement après une panne de courant**.

Ensuite, si le Mac mini est éteint :

1. **Appareils** > Mac mini > **Éteindre** (s'il ne l'est pas déjà).
2. **Maison** > **Prises** : éteins la prise **Mac mini**, attends **10 secondes**, rallume-la.
3. Le Mac mini démarre en environ 1 minute.

> Couper la prise d'un Mac **allumé**, c'est comme débrancher le fil : tu peux perdre ce qui n'était pas enregistré.
> Le panneau te le rappelle si une prise s'appelle « Mac… ».

---

## Si ça ne marche pas

| Problème | Quoi faire |
|---|---|
| « Smart Life refuse ce code utilisateur » | Vérifie le code (majuscules et minuscules comptent). Copie-le de nouveau à l'étape 3. |
| Le scan ne fait rien | Le code QR a expiré : touche **Continuer** pour en avoir un nouveau. Vérifie que tu scannes avec **Smart Life**, pas avec l'appareil photo. |
| « Aucune prise trouvée » | Les barres sont encore dans Geeni. Fais l'étape 2. |
| Une barre est « Hors ligne » | Elle est débranchée, ou elle a perdu le Wi-Fi (après un redémarrage de la box, attends 2 minutes). |
| « La connexion à Smart Life a expiré » | **Prises** > **Réglages** > **Reconnecter**, puis refais l'étape 4. |
| Internet est coupé | Les prises passent par Internet (le nuage Smart Life). Sans Internet, utilise le bouton sur la barre. |

Pour tout enlever : **Prises** > **Réglages** > **Déconnecter**.

---

## Interrupteur Kasa (HS220) et autres appareils TP-Link Kasa

Les appareils **Kasa** n'ont pas besoin de Smart Life : le panneau leur parle **directement sur ton Wi-Fi** (rien ne passe par Internet).

1. Garde l'appareil dans l'appli **Kasa** sur ton iPhone (pas besoin de Tapo). Il doit être sur **le même Wi-Fi que la tablette**.
2. Sur la tablette : **Maison > Lumières**. L'interrupteur apparaît tout seul en moins d'une minute, avec le nom donné dans Kasa.
3. Touche le **gros bouton** pour allumer ou éteindre. Glisse la **barre** pour l'intensité (HS220). Monter la barre allume la lumière.

Si le panneau affiche « Entre ton compte Kasa » : les HS220 récentes demandent le **courriel et le mot de passe de ton compte Kasa**.
Touche **Ajouter / Kasa** (en haut à droite de Lumières), entre-les et touche **Enregistrer**. Ils restent seulement sur la tablette.

Il n'apparaît pas? **Ajouter / Kasa** > **Chercher sur le Wi-Fi**. Sinon entre son adresse IP (appli Kasa > l'appareil > ⚙️ > Infos sur l'appareil,
ou Maison > Wi-Fi). **Modifier** sur sa carte permet de le renommer ou de le retirer du panneau.
