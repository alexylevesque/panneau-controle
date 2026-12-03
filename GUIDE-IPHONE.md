# iPhone + panneau : le plan simple

Fais les 4 étapes dans l'ordre. Une ligne = une action.

---

## ✅ Étape 1 : le raccourci Panneau (fait)

## ✅ Étape 2 : l'automatisation du chargeur (fait)

---

## Étape 2b : savoir s'il est en charge (2 min, si pas encore fait)

Sur l'iPhone, dans **Raccourcis** :

1. Ouvre le raccourci **Panneau**
2. Ajoute l'action **Connecté au chargeur** (cherche « chargeur »)
3. Glisse-la juste sous **Obtenir Niveau de la batterie**
4. Dans **Obtenir le contenu de l'URL**, touche **Ajouter un champ** > **Booléen**
5. Clé : **enCharge**. Valeur : la variable **Connecté au chargeur**
6. **OK**

✔️ Test : branche l'iPhone. Sur la tablette (**Appareils**), c'est écrit « ⚡ En charge ». Débranche : le ⚡ disparaît.

> Facultatif : une 2e automatisation **Wi-Fi** (ton réseau > **Rejoint**) > **Exécuter immédiatement** > **Panneau**.

---

## ✅ Étape 3 : faire sonner l'iPhone (fait)

Son : **Up Down** (inclus dans Pushover), seulement sur l'iPhone. Pour l'arrêter sur l'iPhone, ouvre le message dans Pushover > **Acknowledge**.

---

## ✅ Étape 4 : notifications et appels (fait)

Sur la tablette :

1. **Paramètres** > **Localisation** : **activée**
2. Dans **Chrome**, ouvre :
   `github.com/alexylevesque/panneau-controle/releases/download/pont/pont-iphone.apk`
3. Ouvre le fichier téléchargé > **Installer**
   (si Android bloque : touche **Paramètres** > active **Sources inconnues**, puis reviens)
4. Ouvre **Pont iPhone** > accepte tout

Sur l'iPhone :

5. Installe **nRF Connect for Mobile** (App Store, gratuit)
6. Ouvre-le > **SCAN**
7. À côté de **Panneau** > **CONNECT**
8. Accepte le **jumelage**
9. Accepte **Autoriser les notifications**

✔️ Test : dans Pont iPhone, c'est écrit **« iPhone connecté ✔ »**, et dans le panneau (**Appareils**) tu vois la pastille verte **Connecté**. La pile se met alors à jour toute seule.

---

## Étape 5 : répondre aux messages depuis la tablette (5 min, une fois)

Apple ne laisse pas un autre appareil écrire une réponse par Bluetooth. C'est donc **le Mac** (Mac mini ou MacBook, allumé) qui envoie ta réponse avec son appli **Messages**.

1. Sur le Mac, ouvre **Messages** : connecte-toi avec le **même compte Apple** que l'iPhone
2. Sur l'iPhone : **Réglages** > **Apps** > **Messages** > **Transfert de SMS** > active le Mac (pour écrire aussi aux amis qui n'ont pas d'iPhone)
3. Le programme du Mac se met à jour tout seul. La 1re fois que tu réponds, le Mac demande **« bash veut contrôler Messages »** et **« … accéder à tes contacts »** : touche **OK** / **Autoriser**

✔️ Test : **Appareils** > touche un message de l'appli Messages > choisis une réponse proposée par Gemini (ou écris la tienne) > **Envoyer**. C'est écrit « Envoyé ✔ ».

> Seulement l'appli **Messages** : WhatsApp, Messenger, Snapchat… ne laissent pas répondre depuis un autre appareil.
> La **photo des contacts** (écran d'appel) vient aussi du Mac, de son appli Contacts.

---

## Si ça bloque

Envoie une photo de l'écran où tu es bloqué.
