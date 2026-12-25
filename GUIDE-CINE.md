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
| Bas | Langue, sous-titres, recommencer |
| Retour | Sort du film, la place est gardée |

## Bon à savoir

- Les améliorations de Ciné arrivent avec le bouton **Mettre à jour** du panneau. L'app de la télé n'est pas à réinstaller.
- Comme le panneau, Ciné s'ouvre sans mot de passe sur le Wi-Fi de la maison.
- Un DVD sans affiche garde le nom du disque. Pour corriger le titre et trouver l'affiche : dans Jellyfin, ouvre le film, **⋮ > Identifier**.
- Pour rebrancher Ciné à un autre compte Jellyfin : efface `cine.json` sur la Z200, puis `sudo systemctl restart panneau`.
