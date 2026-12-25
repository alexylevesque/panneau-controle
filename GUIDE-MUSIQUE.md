# Mettre ta musique sur la Z200 avec une clé USB

Tu branches ta clé dans la tour, et les chansons que tu n'as pas encore sont prises toutes seules. Rien n'est changé sur la clé.

## 1. Installer (une seule fois)

Sur le Mac, dans **Terminal** : `ssh alexy@192.168.2.99`, puis :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-musique.sh | bash
```

Ça n'arrête pas les conversions de DVD. L'espace `/mnt/musique` doit aussi exister. D'ici là, une clé branchée ne copie rien.

## 2. Chaque fois que tu as des nouvelles chansons

1. Branche la clé dans la tour.
2. En SSH, tape `importer-musique` pour voir où c'est rendu.
3. Quand ça dit « ✔ Fini, tu peux retirer la clé », retire-la. Si tu la retires trop tôt, remets-la et ça continue.

## Ce qui est fait de chaque chanson

| Sur la clé | Sur la tour |
|---|---|
| WAV, AIFF, ALAC, APE… | FLAC : exactement le même son, moins gros. C'est vérifié après chaque conversion. |
| FLAC, MP3, M4A, OGG, WMA… | Copiée comme elle est |
| La même chanson deux fois (même en MP3 et en WAV) | Une seule, la meilleure des deux |
| Un remix ou une version vraiment différente | Gardée à part |

- Les chansons vont dans `Artiste/Album/`. Celles sans nom d'artiste vont dans `À trier`.
- Tu peux déplacer ou renommer des chansons, elles sont reconnues par leur son. Si tu en effaces une et qu'elle est encore sur la clé, elle revient.
- Quand une meilleure version arrive, l'ancienne est mise de côté dans `/mnt/musique/.import/remplacees`.
- Il reste toujours au moins 500 Mo libres. S'il manque de place, c'est écrit.

Pour voir ce qui a été fait de chaque chanson : `importer-musique details`

Formats de clé acceptés : ExFAT, FAT32, NTFS, ext4 et Mac OS étendu. Le format APFS du Mac ne marche pas.
