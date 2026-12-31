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
3. Quand ça dit « ✔ Copie finie, tu peux retirer la clé », retire-la. Si tu la retires trop tôt, remets-la et ça continue.
4. Le tri continue tout seul, même après un redémarrage. Tu peux remettre la clé avec d'autres chansons pendant ce temps.

## Ce qui est fait de chaque chanson

| Sur la clé | Sur la tour |
|---|---|
| WAV, AIFF, ALAC, APE… | FLAC : exactement le même son, moins gros. C'est vérifié après chaque conversion. |
| FLAC, MP3, M4A, OGG, WMA… | Copiée comme elle est |
| La même chanson deux fois (même en MP3 et en WAV) | Une seule, la meilleure des deux |
| Un remix ou une version vraiment différente | Gardée à part |

- Les albums d'au moins deux chansons vont dans `Artiste/Album/`. Toutes les autres chansons vont dans `Solo` (voir plus bas). Un album dont on ne connaît pas l'artiste reste dans `À trier`.
- Si une chanson n'a pas d'album écrit dedans, mais qu'elle est dans un dossier d'album sur la clé (comme `Album (2020)`), la tour se sert du dossier. `Solo` et `Musique-laptop` ne comptent pas comme des albums.
- Si l'artiste d'un album de `À trier` est inconnu, dis-le à la tour : `importer-musique artiste "NITROUS" "Don Toliver"`. Les noms sont écrits avec tes majuscules, et la même commande peut corriger un album déjà rangé avec cet artiste. Pour une chanson seule, mets son titre à la place de l'album.
- Tu peux déplacer ou renommer des chansons, elles sont reconnues par leur son. Si tu en effaces une et qu'elle est encore sur la clé, elle revient.
- Quand une meilleure version arrive, l'ancienne est mise de côté dans `/mnt/musique/.import/remplacees`.
- Un peu de place reste toujours libre sur le disque. S'il en manque pour la musique, c'est écrit.
- Si un doublon a un meilleur nom que la chanson gardée, son nom est pris.

Pour voir ce qui a été fait de chaque chanson : `importer-musique details`

Formats de clé acceptés : ExFAT, FAT32, NTFS, ext4 et Mac OS étendu. Le format APFS du Mac ne marche pas.

## Donner plus de place à la musique

Avec le nombre de Go permis (ici 256). La musique va sur le disque de films le plus vide, et le reste demeure aux films. Aucune partition ne change et les conversions continuent. Relance avec un autre nombre pour changer la limite.

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/agrandir-musique.sh | bash -s -- 256
```

L'ancienne place de la musique reste sur le disque, sans servir. Pour la supprimer et donner sa place aux films, quand aucun film ne se convertit :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/retirer-ancienne-musique.sh | bash
```

Il vérifie d'abord que chaque ancienne chanson est encore dans `/mnt/musique`, en comparant le son. S'il en manque une, il n'efface rien et donne la liste.

## Reconnaître les chansons au son, comme Shazam

Une fois tout le tri fini, pour les chansons à qui il manque le titre, l'artiste ou l'album :

```
importer-musique reconnaitre
```

La première fois, il demande deux clés gratuites d'[AcoustID](https://acoustid.org) et explique où les prendre. Seulement l'empreinte du son et la durée sont envoyées. **Aucun nom ne change à cette étape.** Ensuite :

| Commande | Ce qu'elle fait |
|---|---|
| `importer-musique liste-noms` | Montre la liste « ancien nom → nouveau nom » |
| `importer-musique appliquer-noms` | Change les noms, sauf ceux que tu refuses, après un OUI |
| `importer-musique annuler-noms` | Remet les noms d'avant |

- C'est le son qui décide, pas l'allure du titre. Si le son confirme « abcedf », le titre reste.
- S'il y a un doute, la chanson garde son nom : autre artiste (souvent une reprise du même titre), autre titre, remix ou concert dans un seul des deux noms, artiste invité perdu. Pour voir ces cas : `importer-musique liste-noms douteux`
- `importer-musique reconnaitre tout` compare aussi les chansons qui ont déjà un nom complet. La liste vient avant, comme d'habitude.

## Le dossier `Solo`, pareil sur la clé et sur la tour

La tour et la clé suivent la même règle :

- Une chanson va dans `Solo` si tu en as une seule de son album, si elle n'a pas d'album ou si elle est inconnue. Dans Jellyfin, elles sont toutes dans un seul album « Solo ». L'artiste et le titre restent.
- Si une deuxième chanson du même album arrive, ou si la reconnaissance au son trouve l'album, la chanson sort de `Solo` et rejoint son album.
- Une compilation avec plusieurs artistes reste ensemble, dans `Various Artists`. « Artiste feat. Invité » va avec l'album de « Artiste ».
- Les versions rebassées restent dans `Rebassed`.

L'album d'avant est gardé en note. Pour tout remettre comme avant sur la tour : `importer-musique annuler-solo`. Pour regrouper de nouveau : `importer-musique remettre-solo`.

## Les pochettes

Après chaque tri, la tour cherche les pochettes qui manquent sur [MusicBrainz](https://musicbrainz.org) et le [Cover Art Archive](https://coverartarchive.org) (gratuits, sans compte). Si l'image n'y est pas, elle essaie [TheAudioDB](https://www.theaudiodb.com), le site que Jellyfin utilise aussi. En dernier, elle regarde sur Deezer. Pour un dossier d'artiste, elle cherche aussi par titre de chanson, et l'artiste et la chanson doivent correspondre tous les deux. Si un site est occupé, elle réessaie toute seule plus tard. Seulement les noms de l'artiste, de l'album et des chansons sont envoyés. S'il y a un doute sur l'album, rien n'est ajouté. Pour les chansons de `Solo`, rien n'est cherché, mais une image déjà dans la chanson reste.

Une image choisie à la main passe avant toutes les autres et n'est jamais remplacée : mets-la dans `serveur/musique/pochettes/`, avec son dossier dans `choix.json` (« Artiste/Album »), puis relance `tout-ranger.sh`. Un dossier sans pochette trouvée prend `mix.jpg`, et on ne cherche plus d'image pour lui. Pour la changer, ajoute son image dans `choix.json`.

La tour vérifie aussi chaque pochette une fois. Une image de vidéo, ou l'image d'une seule chanson, est remplacée par la pochette officielle si l'artiste et l'album correspondent. Les doutes sont dans `importer-musique photos-a-voir`.

En dernier, `importer-musique mettre-photos` met la photo du `cover.jpg` dans toutes les chansons de chaque dossier, y compris `Solo`, pour qu'elle se voie aussi sur une radio de char. Le son ne change pas. Pour remettre les anciennes images : `importer-musique annuler-photos`.

`importer-musique bilan` dit combien d'albums ont une pochette, et lesquels n'en ont pas. Dans Jellyfin, il faut relancer une analyse de la bibliothèque pour les voir.

## Les albums en double

Le même album écrit de deux façons (« L'Album » et « L Album », « LOFT » et « Loft », « Drake » et « Drake & Rihanna », « 21 » et une chanson de « 21 (Deluxe Edition) ») peut être réuni :

```
importer-musique doubles
```

La liste s'affiche d'abord, et rien ne change sans un OUI. Après, les prochains albums en double sont réunis tout seuls, sur la tour et sur la clé. Deux albums d'au moins 3 chansons chacun, comme « Album » et « Album (Deluxe) », restent séparés. Pour revenir en arrière : `importer-musique annuler-doubles`.

## Rendre la clé pareille à la tour

Une seule commande, sur la tour :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/tout-ranger.sh | bash -s cle
```

Écris OUI, branche la clé et laisse-la branchée jusqu'à « 🎉 Clé prête ». La tour prend d'abord les chansons qui lui manquent, les range, puis remplit la clé.

- La clé a deux grands dossiers : `Albums` (les vrais albums et les compilations) et `Artistes` (les chansons seules d'un artiste). `Solo`, `Rebassed`, `Humour` et `À identifier` restent à côté.
- Chaque chanson de la clé est remplacée par celle de la tour, avec son nom, son dossier et sa photo. La vieille est effacée seulement quand la nouvelle est écrite et relue sur la clé. Les doublons mis de côté sur la tour partent aussi de la clé.
- Les vieux dossiers sont enlevés seulement s'il ne reste qu'un cover ou une icône dedans. `Laptop de papa` et les fichiers que la tour ne connaît pas ne bougent pas.
- Si ça coupe, recolle la commande : elle continue où elle était rendue. Les fois d'après, elle écrit seulement ce qui a changé.

## Les versions rebassées

Une version rebassée n'est jamais un doublon de l'originale : la tour compare aussi les basses, et les Hz écrits dans le nom. Deux versions avec des Hz différents sont gardées toutes les deux.

Celles qui sont dans un dossier `Rebassed`, ou qui ont leurs Hz dans le nom, vont dans `Rebassed` sur la tour, avec leur nom de la clé. Elles ne sont pas envoyées à la reconnaissance au son, parce qu'elles seraient prises pour l'originale.

## Les pochettes en icône des dossiers, sur le Mac

La commande laisse une image cachée dans chaque nouveau dossier. Après, branche la clé dans le Mac et colle ceci dans le Terminal du Mac :

```
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/outils/icones-cle.sh | bash
```

Les vieux dossiers d'albums sans chanson vont dans `Documents/Vieux covers de la clé`, puis chaque dossier prend son cover comme icône. Si ça coupe, recolle la commande.

## Tout ranger d'un coup

Une seule commande, sur la tour. Elle met aussi le panneau à jour, et on peut la recoller sans danger :

```bash
curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/tout-ranger.sh | bash
```

Elle travaille toute seule ensuite, même si le Terminal est fermé ou si la tour redémarre. Rien n'est effacé.

- Un album d'au moins deux chansons a son dossier. Le même album en deux dossiers devient un seul album.
- Un album à plusieurs disques a des dossiers `CD1`, `CD2`…, avec un disque transparent (`cover.png`). Les chansons gardent la vraie pochette.
- Les chansons seules d'un artiste vont dans un dossier à son nom quand il en a au moins deux. Sinon, elles vont dans « Solo », comme les megamix. Les volumes d'une même série, comme « D.J. Club Mix Vol. 1 » et « Vol. 3 », vont ensemble dans un dossier au nom de la série.
- La vidéo et l'audio de la même chanson sont un doublon : le plus gros fichier reste, l'autre va dans `/mnt/musique/.import/doublons`. Un remix n'est jamais un doublon de l'originale.
- Les spectacles d'humour vont dans « Humour ». Pour en ajouter un : `importer-musique humour "nom du fichier"`.
- Le même artiste écrit de plusieurs façons, comme « 50cent » et « 50 Cent », prend la bonne écriture. Un titre comme « Boney M Daddy cool » donne l'artiste et le titre. La liste des artistes connus est dans `serveur/musique/artistes.json`.
- Les « Piste 05 » d'un CD copié sans ses noms vont dans un album au nom de leur dossier. Si le dossier ne dit rien, elles vont dans « À identifier ».
- Une chanson qui pose problème reste où elle est, et elle est notée dans `importer-musique details`.

Pour voir le résultat : `importer-musique bilan`. Pour revenir en arrière : `importer-musique annuler-corrections`, `annuler-doublons`, `annuler-doubles` ou `annuler-solo`.
La liste des doublons : `importer-musique liste-doublons`.

## La machine à rebasser

Dans la page **Musique** du panneau, touche **Rebasser** :

1. Cherche une chanson de la tour, ou touche « Ajouter un fichier » pour en envoyer une (15 minutes au maximum).
2. Il trouve de 1 à 3 grosses basses, et propose des Hz. Écris ceux que tu veux.
3. Un avis te dit en direct si ça va bien sonner : trop proche ou trop loin de l'originale, basses trop proches ou trop loin l'une de l'autre, donc peut-être fausses avec la chanson. Il propose d'autres Hz, mais c'est ton oreille qui décide.
4. Touche « Rebasser », puis écoute le début, l'avant et l'après.
5. Touche « Garder dans Rebassed ». Rien n'est ajouté à ta musique avant ça.

- **Les Hz proposés** : la basse la plus grave descend entre 28 et 30 Hz, et les autres du même nombre de notes, pour rester dans le ton. Une basse déjà plus grave ne bouge pas. Tu peux aussi monter les basses : écris des Hz plus hauts que l'originale, jusqu'à 120. Pour mesurer les dB, mets le même chiffre partout, par exemple 50 : toute la basse joue cette note.
- **La force « Automatique »** : la basse est montée autant que possible, mais la voix du chanteur ne baisse presque pas (3 dB au maximum, moins si possible). Rien ne sature.
- **La voix TAA** : la musique baisse pendant la voix, et il n'y a pas de basse. Si la basse arrive trop vite, une ou deux mesures sans basse sont ajoutées avant. Le rythme ne change pas. La grosse voix revient à chaque nouvelle chanson. « Mettre ma voix » prend un enregistrement de ton iPhone.
- L'originale ne change jamais. Si la même version existe déjà, la nouvelle prend un numéro.
- La chanson est en FLAC 24 bits. Pars d'un FLAC si tu peux : un MP3 garde sa qualité de MP3.
- Beaucoup de subs ne jouent presque rien sous 25 Hz. Monte le volume doucement.

Si le panneau dit qu'il ne peut pas écrire dans « Rebassed », colle ceci une fois dans le Terminal de la tour : `sudo chown "$USER" /mnt/musique/Rebassed`
