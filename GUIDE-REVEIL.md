# Réveil Pablo : ce qu'il faut faire sur ton iPhone

Tu gardes ton alarme d'iPhone comme d'habitude. Quand elle sonne, la lumière s'allume à fond et une chanson part
dans le Google Home. Quand la chanson finit, Pablo dit l'heure et la météo.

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
3. La case doit dire « Quand l'alarme … **Sonne** ». Si ton iPhone n'offre pas **Sonne**, prends **Est arrêtée** : tout part quand tu arrêtes l'alarme
4. Laisse **N'importe quelle alarme** : ça marche même si l'heure change tous les jours. Une alarme l'après-midi part donc le réveil aussi
5. Touche la flèche **›** et vérifie que c'est sur **Exécuter immédiatement**

## Étape 2 : avertir le panneau

1. Ajoute l'action **Obtenir le contenu de l'URL**
2. Dans l'URL, écris l'adresse affichée en bas de **Réglages > Réveil** sur le panneau. Normalement :
   `http://192.168.2.99:8080/api/reveil/action/reveil`
3. Touche la petite flèche pour voir les options :
   - **Méthode** : **POST**
   - **Corps de la requête** : **JSON**
4. Touche **OK**

## Étape 3 : essayer

1. Rouvre l'automatisation et touche **▶** en bas. L'iPhone demande des permissions (réseau) : réponds **Toujours autoriser** ou **Autoriser**. C'est important de le faire maintenant, sinon il les demandera le matin et Pablo ne dira rien.
2. Mets une alarme dans 2 minutes, verrouille l'iPhone, attends qu'elle sonne.
3. La lumière s'allume et la chanson part. Arrête l'alarme sur l'iPhone : la chanson continue, puis Pablo parle.

---

## La chanson

Dans **Réglages > Réveil** :

1. Ouvre `http://192.168.2.99:8080` sur ton Mac
2. **Réglages > Réveil > Ajouter une chanson**, puis choisis ton fichier MP3 ou M4A

Les choix :

- **Mon top** : un extrait de 30 secondes d'une chanson que tu as écoutée cette semaine (Deezer donne seulement 30 secondes gratuitement)
- **Mes chansons** : une chanson complète, au hasard parmi les fichiers MP3 ou M4A que tu ajoutes.
- **Aucune** : Pablo parle tout de suite, sans musique

Pour l'arrêter :

- **« Hey Google, stop »** : la chanson s'arrête et Pablo parle tout de suite.
- **« Hey Pablo, arrête le réveil »**, ou **Arrêter** dans Réglages > Réveil : tout s'arrête.

## Bon à savoir

- Dis « Hey Pablo, arrête l'alarme » : la chanson s'arrête et Pablo dit quand même l'heure, la météo et tes rendez-vous. « Hey Pablo, tais-toi » arrête tout.
- Si tu mets **Rappel** (snooze), la lumière et la chanson repartent quand l'alarme resonne.
- La lumière se règle dans **Réglages > Réveil > Allumer la lumière à fond**.
- Pendant 10 minutes, la lumière ne peut pas être éteinte : si tu la fermes, le panneau la rallume. Après, c'est toi qui
  l'éteins. Ça s'enlève dans **Réglages > Réveil > Empêcher de l'éteindre**. Avec un essai, c'est une minute.
- Le réveil met le Google Home à 75 %, jamais plus, puis à 50 % après la chanson. Pour moins fort : **Réglages > Réveil > Volume du réveil**.
- La chanson baisse quand tu dis « Hey Pablo », puis reprend.
- Si le Google Home joue déjà autre chose ou est débranché, c'est la tablette qui parle, sans chanson.

## Si ça ne marche pas

Regarde **Réglages > Réveil** sur le panneau : la ligne **Dernier réveil** dit l'heure et le problème.

- L'heure n'a pas changé : l'iPhone n'a pas appelé. Vérifie **Exécuter immédiatement**, le Wi-Fi et l'adresse.

---

## Plus tard, si tu veux tes rendez-vous

Dans la même automatisation, avant **Obtenir le contenu de l'URL** :

1. Ajoute l'action **Rechercher des événements de calendrier**
2. Touche **Ajouter un filtre** et mets : **Date de début** · **est aujourd'hui**
3. Ajoute l'action **Texte**. Dedans, mets trois lignes :
   - ligne 1 : la variable **Événements de calendrier**. Touche-la ensuite et choisis **Date de début**
   - ligne 2 : trois tirets `---`
   - ligne 3 : encore la variable **Événements de calendrier**. Touche-la et choisis **Titre**
4. Dans **Obtenir le contenu de l'URL** : **Ajouter un champ** > **Texte**. Clé : `rdv`. Valeur : la variable **Texte**

Ils vont de l'iPhone au panneau par ton Wi-Fi. Pablo les dit après la météo, puis ils sont oubliés.
Si le panneau dit « il manque la ligne --- », refais le **Texte**.
