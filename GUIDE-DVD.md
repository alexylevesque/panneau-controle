# Regarder tes DVD sur la télé

La Z200 copie tes DVD sur ses disques de films, et tu les regardes sur la télé avec notre app **Ciné** ([guide](GUIDE-CINE.md)). Astra marche aussi, comme plus bas.

> La tour regarde la vidéo elle-même au début de la copie : si un verrou anti-copie la brouille, elle la refuse, et rien n'est copié. Sinon, MakeMKV copie le film. Sans MakeMKV, ou si le disque a plusieurs films ou plusieurs versions, la tour copie le disque elle-même.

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

1. Sur l'iPad, ouvre **Maison › DVD**, puis **Ouvrir**. Mets le disque et appuie sur **Fermer**.
2. Le nom du disque s'affiche. Appuie sur **Copier**.
3. Quand le tiroir s'ouvre, reprends le disque. La tour convertit ensuite le film toute seule.
4. Le film apparaît dans Astra dès qu'il est converti. Les bonus et la version courte du film sont sautés.

Pour mettre à jour seulement la copie des DVD, en SSH sur la Z200 (Jellyfin et la conversion en cours ne sont pas touchés) :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-dvd.sh | bash -s -- copie
```

Pour voir où c'est rendu, en SSH sur la Z200 : `copie-dvd`

Pour effacer un film : dans Ciné, ouvre sa page, puis **Supprimer**. Ou en SSH : `sudo rm -r "/mnt/films/Nom du film"`

## Ajouter un disque pour les films

Le nouveau disque s'ajoute au même dossier `/mnt/films` : rien à changer dans Jellyfin. En SSH sur la Z200, trouve son modèle avec `lsblk -o NAME,SIZE,MODEL`, puis mets-le à la fin (ici, WD10EZEX) :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/ajouter-disque-films.sh | bash -s -- WD10EZEX
```

**Le nouveau disque est effacé**, après une confirmation. Chaque film est sur un seul des disques : si un disque brise, tu perds seulement les films qui étaient dessus.

Pour donner aux films la place que la sauvegarde de nuit n'utilise pas (ici, elle garde 32 Go, la musique prend 32 Go dans `/mnt/musique`, et rien n'est effacé), quand aucun film ne se convertit :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/ajouter-disque-films.sh | bash -s -- --sauvegarde 32 32
```
