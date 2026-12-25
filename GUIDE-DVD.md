# Regarder tes DVD sur la télé

La Z200 copie tes DVD sur le Toshiba, et tu les regardes sur la télé avec notre app **Ciné** ([guide](GUIDE-CINE.md)). Astra marche aussi, comme plus bas.

> Un DVD avec un verrou anti-copie (presque tous les films du commerce) est refusé : le tiroir s'ouvre tout de suite.

## 1. Installer (une seule fois)

Sur le Mac, dans **Terminal** : `ssh alexy@192.168.2.99`, puis :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-dvd.sh | bash
```

## 2. Créer ton compte Jellyfin (une seule fois)

1. Sur le Mac, ouvre **http://192.168.2.99:8096**.
2. Choisis la langue, puis un nom et un mot de passe.
3. **Ajouter une médiathèque** : type **Films**, dossier **/mnt/films**.
4. **Suivant** jusqu'à la fin.

## 3. Sur la télé (une seule fois)

Dans **Astra**, entre `http://192.168.2.99:8096`, puis ton nom et ton mot de passe.

## Ensuite, pour chaque DVD

1. Mets le disque dans la Z200. La copie part toute seule.
2. Quand le tiroir s'ouvre, reprends le disque. La tour convertit ensuite le film pour la télé.
3. Le film apparaît dans Astra dès qu'il est converti. Les bonus et la version courte du film sont sautés.

Pour voir où c'est rendu, en SSH sur la Z200 : `copie-dvd`

Pour effacer un film : `sudo rm -r "/mnt/films/Nom du film"`
