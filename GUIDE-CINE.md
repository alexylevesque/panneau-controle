# Ciné, notre app de films sur la télé

Ciné montre les films de la Z200 (Jellyfin) avec leurs affiches. Elle remplace Astra.

## 1. Mettre le panneau à jour (une seule fois)

Sur la tablette : **Réglages > 🔄 Mettre à jour**. Ensuite, sur le Mac, `http://192.168.2.99:8080/cine/` ouvre déjà Ciné : pratique pour l'essayer avant la télé (flèches, Entrée, Échap).

## 2. Installer l'app sur la télé (une seule fois)

Allume la télé. Sur le Mac où Pont Télé a été installé, dans le **terminal de PyCharm** :

```
bash -c "$(curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/vega/installer-cine.sh)"
```

## 3. Brancher tes films (une seule fois)

Ciné montre un code. Scanne le code QR avec l'iPhone, connecte-toi à Jellyfin et accepte le code. Aucun mot de passe à taper sur la télé.

## Télécommande

| Touche | Pendant un film |
|---|---|
| Centre | Pause, lecture |
| Gauche, droite | 10 secondes ; garde le doigt dessus pour aller plus vite |
| Bas | Langue, sous-titres, image, recommencer |
| Retour | Sort du film, la place est gardée |

## Changer le titre d'un film

1. Ouvre le film, puis **Trouver le vrai titre** (ou **Changer le titre**).
2. Écris le titre, même avec des fautes.
3. Choisis le bon film dans **Tu voulais dire…**. L'affiche, la photo, la description et les acteurs arrivent tout seuls.

Aucun bon choix ? Prends **Aucun de ceux-là** : Ciné garde le titre que tu as écrit.

## Chercher un film

À l'accueil, monte avec **Haut** jusqu'à la barre **Chercher un film**. Écris un bout du titre : les espaces, les tirets, les accents et les petites fautes ne comptent pas. Sur un ordinateur, commence juste à taper.

## Supprimer un film

Ouvre le film, puis **Supprimer**. Ciné demande « Êtes-vous sûr ? », puis efface pour toujours le film et ses bonus sur la Z200. Le DVD peut être recopié ensuite.

Si Ciné dit que la tour n'a pas encore la permission, en SSH sur la Z200 (une seule fois) :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-dvd.sh | bash -s -- copie
```

## Français du Québec

Dans **Bas > Réglages**, Ciné écrit **Français (QC)** ou **Français (France)** quand le fichier le dit. Les DVD ne le disent presque jamais. Dans ce cas, choisis une piste en français, écoute, puis prends **C'est celle du Québec** dans le même menu. Ciné s'en souvient pour ce film et la met en premier.

## Bandes-annonces

- **À l'accueil** : reste 2 secondes sur un film, et sa bande-annonce part en haut. Reste encore 10 secondes, et elle prend tout l'écran. Retour l'arrête, le centre ouvre le film.
- **Sur la page du film** : le bouton **Bande-annonce**. Centre = pause, gauche et droite = 10 secondes, Retour = sortir.
- Elles viennent de YouTube : en français d'abord, sinon en anglais, sans sous-titres. Il faut internet, et YouTube peut mettre une pub avant.

## Bon à savoir

- **Image** : sur un ordinateur, Ciné peut affiner l'image des DVD : **Bas > Réglages > Plus nette**. Sur la Fire TV, ce choix n'existe pas, il ferme l'app.
- Les améliorations de Ciné arrivent avec le bouton **Mettre à jour** du panneau. L'app de la télé n'est pas à réinstaller.
- La **version** est écrite à côté de « Ciné », en haut. Quand Ciné est ouvert sur l'accueil, il prend la nouvelle version tout seul en 30 secondes.
- Comme le panneau, Ciné s'ouvre sans mot de passe sur le Wi-Fi de la maison.
- Ciné reconnaît tout seul un film dont le titre est exact. Il lui faut internet sur la Z200.
- Le changement de titre ne renomme aucun fichier sur la Z200.
- Pour rebrancher Ciné à un autre compte Jellyfin : efface `cine.json` sur la Z200, puis `sudo systemctl restart panneau`.
