# Réveil Pablo : ce qu'il faut faire sur ton iPhone

Tu gardes ton alarme d'iPhone comme d'habitude. Quand tu l'arrêtes, Pablo prend la suite dans le Google Home :
l'heure, la météo, ce que tu as à ton calendrier, puis une chanson.

À faire une seule fois, environ 5 minutes. L'iPhone doit être sur le Wi-Fi de la maison.

> Selon ta version d'iOS, un bouton peut avoir un nom un peu différent.

---

## Avant : le panneau

1. **Réglages > Système > Mettre à jour**
2. **Réglages > Réveil > Essayer maintenant** : Pablo doit parler dans le Google Home

## Étape 1 : créer l'automatisation

Sur l'iPhone, dans l'appli **Raccourcis** :

1. En bas, touche **Automatisation**, puis **+**
2. Choisis **Alarme**
3. Touche **Est arrêtée** (enlève **Est retardée** si c'est coché)
4. Choisis ton alarme :
   - **Réveil** si ton alarme vient de Sommeil (le programme de sommeil)
   - **Existant**, puis ton alarme du matin, si elle est dans la liste des alarmes de l'Horloge
5. Coche **Exécuter immédiatement**, puis touche **Suivant**
6. Touche **Nouvelle automatisation vierge**

## Étape 2 : prendre tes rendez-vous

1. Ajoute l'action **Rechercher des événements de calendrier**
2. Touche **Ajouter un filtre** et mets : **Date de début** · **est aujourd'hui**
3. Ajoute l'action **Texte**. Dedans, mets trois lignes :
   - ligne 1 : la variable **Événements de calendrier**. Touche-la ensuite et choisis **Date de début**
   - ligne 2 : trois tirets `---`
   - ligne 3 : encore la variable **Événements de calendrier**. Touche-la et choisis **Titre**

Pas de calendrier sur ton iPhone ? Saute l'étape 2, et dans l'étape 3, ne mets pas le champ **rdv**.

## Étape 3 : avertir le panneau

1. Ajoute l'action **Obtenir le contenu de l'URL**
2. Dans l'URL, écris l'adresse affichée en bas de **Réglages > Réveil** sur le panneau. Normalement :
   `http://192.168.2.99:8080/api/reveil/action/reveil`
3. Touche la petite flèche pour voir les options :
   - **Méthode** : **POST**
   - **Corps de la requête** : **JSON**
   - **Ajouter un champ** > **Texte**. Clé : `rdv`. Valeur : la variable **Texte** de l'étape 2
4. Touche **OK**

## Étape 4 : essayer

1. Rouvre l'automatisation et touche **▶** en bas. L'iPhone demande des permissions (calendrier, réseau) : réponds **Toujours autoriser** ou **Autoriser**. C'est important de le faire maintenant, sinon il les demandera le matin et Pablo ne dira rien.
2. Mets une alarme dans 2 minutes (la même que tu as choisie à l'étape 1), verrouille l'iPhone, attends qu'elle sonne et arrête-la.
3. Pablo doit parler.

---

## La chanson

Dans **Réglages > Réveil** :

- **Mon top** : un extrait de 30 secondes d'une chanson que tu as écoutée cette semaine (Deezer donne seulement 30 secondes gratuitement)
- **Mes chansons** : une chanson complète, au hasard parmi les fichiers MP3 ou M4A que tu ajoutes. Le plus facile est d'ouvrir le panneau sur ton Mac pour les ajouter
- **Aucune** : Pablo parle, sans musique

Pour l'arrêter : **« Hey Pablo, arrête la chanson »**, **« Hey Google, stop »**, ou **Arrêter** dans Réglages > Réveil.

## Bon à savoir

- **Rappel** (snooze) ne réveille pas Pablo : seulement **Arrêter**.
- Le volume est celui du Google Home : ne le laisse pas trop bas le soir.
- Si le Google Home joue déjà autre chose ou est débranché, c'est la tablette qui parle, sans chanson.
- Tes rendez-vous vont de l'iPhone au panneau par ton Wi-Fi. Ils sont dits, puis oubliés.

## Si ça ne marche pas

Regarde **Réglages > Réveil** sur le panneau : la ligne **Dernier réveil** dit l'heure et le problème.

- L'heure n'a pas changé : l'iPhone n'a pas appelé. Vérifie **Exécuter immédiatement**, le Wi-Fi et l'adresse.
- « il manque la ligne --- » : refais le **Texte** de l'étape 2.
