#!/bin/bash
# Supprime l'ancien espace musique de 32 Go de la Z200, resté là après agrandir-musique.sh, et donne sa place aux films.
# À lancer sur la Z200 (en SSH), avec ton utilisateur normal :
#   curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/retirer-ancienne-musique.sh | bash
# Avant d'effacer, il vérifie que le son de chaque ancienne chanson est encore dans /mnt/musique. S'il en manque une seule, il s'arrête.
# La place va à la partie de films juste à côté, /mnt/films-3, qui est refaite plus grosse. Il s'arrête si elle contient un film.
set -euo pipefail

FILMS="/mnt/films"
VOISIN="/mnt/films-3"
MUSIQUE="/mnt/musique"
FSTAB="/etc/fstab"
OUTIL="/usr/local/bin/importer-musique"
RAPPORT="$HOME/chansons-manquantes.txt"
SERVICES=(jellyfin.service conversion-dvd.path)
TEMP=""
ETAPE=rien                  # rien, debranche, table (les partitions changent), efface (trop tard pour revenir)
REMETTRE=()

refuser() { echo "❌ $* Je n'ai rien changé." >&2; exit 1; }

# Ces services restent « activating » pendant tout leur travail : « is-active » dirait non
en_marche() { [[ "$(systemctl show -p ActiveState --value "$1")" =~ ^(active|activating)$ ]]; }

verifier_repos() {
  if en_marche copie-dvd.service || pgrep -f 'copie-dvd (auto|copier)' >/dev/null || pgrep -x makemkvcon >/dev/null; then
    refuser "Un DVD est en train de se copier. Recommence quand le tiroir s'ouvre."
  fi
  if en_marche conversion-dvd.service; then
    refuser "Un film se convertit, et il recommencerait à zéro. Attends que « copie-dvd » n'en montre plus."
  fi
  if pgrep -f 'sauvegarde\.sh' >/dev/null; then refuser "La sauvegarde est en marche. Recommence dans quelques minutes."; fi
  if systemctl list-units --no-legend --state=active,activating 'importer-musique*.service' | grep -q .; then
    refuser "La tour range de la musique. Recommence quand « importer-musique » dit que c'est fini."
  fi
}

# champ PARTITION start|size : en secteurs, d'après la table du disque
champ() {
  sudo sfdisk -J "$DISQUE" | python3 -Ic '
import json, sys
for p in json.load(sys.stdin)["partitiontable"]["partitions"]:
    if p["node"] == sys.argv[1]:
        print(p[sys.argv[2]])' "$1" "$2"
}

# Les lettres des disques changent quand on les replace : on part de /mnt/films-3, et l'ancienne musique est juste avant
trouver_partitions() {
  local trouvees
  mountpoint -q "$FILMS" || refuser "$FILMS n'est pas branché."
  mountpoint -q "$MUSIQUE" || refuser "$MUSIQUE n'est pas branché."
  mountpoint -q "$VOISIN" || refuser "$VOISIN n'est pas branché."
  PART_FILMS=$(findmnt -n -o SOURCE "$VOISIN")
  DISQUE=$(lsblk -dnpo PKNAME "$PART_FILMS")
  [[ -b "$DISQUE" ]] || refuser "Je ne trouve pas le disque de $VOISIN."
  trouvees=$(lsblk -nrpo NAME,FSTYPE,LABEL "$DISQUE" | awk '$2 == "ext4" && $3 == "musique" { print $1 }')
  [[ -n "$trouvees" ]] || refuser "L'ancien espace musique n'est plus sur ce disque."
  [[ "$(wc -l <<< "$trouvees")" = 1 ]] || refuser "Il y a plusieurs espaces « musique » sur ce disque."
  ANCIENNE="$trouvees"
  UUID_ANCIENNE=$(lsblk -dno UUID "$ANCIENNE")
  UUID_FILMS=$(lsblk -dno UUID "$PART_FILMS")
  [[ -n "$UUID_ANCIENNE" && -n "$UUID_FILMS" ]] || refuser "Je ne peux pas identifier les partitions."
  [[ -z "$(findmnt -n -o TARGET -S "$ANCIENNE" || true)" ]] || refuser "L'ancien espace musique sert encore."
  if awk '$1 !~ /^#/' "$FSTAB" | grep -qF -e "$UUID_ANCIENNE" -e "$ANCIENNE" -e "LABEL=musique"; then
    refuser "L'ancien espace musique est encore dans $FSTAB."
  fi
  if lsblk -nrpo MOUNTPOINTS "$DISQUE" | grep -q "$MUSIQUE"; then refuser "Ta musique actuelle est sur le même disque."; fi
  awk -v u="UUID=$UUID_FILMS" -v m="$VOISIN" '$1 == u && $2 == m { trouve = 1 } END { exit !trouve }' "$FSTAB" || refuser "$VOISIN n'est pas dans $FSTAB comme prévu."
}

verifier_places() {
  local fin_ancienne
  DEBUT=$(champ "$ANCIENNE" start)
  fin_ancienne=$(( DEBUT + $(champ "$ANCIENNE" size) ))
  FIN=$(( $(champ "$PART_FILMS" start) + $(champ "$PART_FILMS" size) ))
  # Collées, à 1 Mo près
  (( $(champ "$PART_FILMS" start) >= fin_ancienne && $(champ "$PART_FILMS" start) - fin_ancienne <= 2048 )) \
    || refuser "L'ancien espace musique n'est pas juste avant $VOISIN."
}

verifier_voisin_vide() {
  local reste
  reste=$(sudo find "$VOISIN" -mindepth 1 -path "$VOISIN/lost+found" -prune -o ! -type d -printf '   %p\n' | awk 'NR <= 5')
  [[ -z "$reste" ]] || { echo "$reste"; refuser "Il y a déjà des films dans $VOISIN, et il faudrait l'effacer."; }
}

# Compare le son, pas les fichiers : depuis, la tour a changé les noms, les étiquettes et les pochettes
comparer() {
  python3 -I - "$OUTIL" "$1" "$MUSIQUE" "$TEMP" "$RAPPORT" <<'PY'
import collections, concurrent.futures, filecmp, importlib.machinery, importlib.util, json, os, sqlite3, stat, sys
from pathlib import Path

sys.dont_write_bytecode = True
outil, ancien, musique, temp, rapport = sys.argv[1:]
ancien, musique = Path(ancien), Path(musique)
chargeur = importlib.machinery.SourceFileLoader('importer_musique', outil)
im = importlib.util.module_from_spec(importlib.util.spec_from_loader('importer_musique', chargeur))
chargeur.exec_module(im)
im.IMPORT = Path(temp)          # ses fichiers de travail
IMAGES = {'.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.nfo', '.ini', '.db'}


def echec(erreur):
    raise erreur


def fichiers(racine):
    """Tous les vrais fichiers. Un dossier illisible arrête tout."""
    for dossier, sous, noms in os.walk(racine, onerror=echec):
        if Path(dossier) == racine:
            sous[:] = [d for d in sous if d != 'lost+found']
        for nom in noms:
            chemin = os.path.join(dossier, nom)
            s = os.lstat(chemin)
            if stat.S_ISREG(s.st_mode):
                yield Path(chemin), s


def lignes(base, demande, options):
    if not base.is_file():
        return []
    lien = sqlite3.connect(f'{base.as_uri()}?{options}', uri=True, timeout=60)
    lien.row_factory = sqlite3.Row
    try:
        return lien.execute(demande).fetchall()
    except sqlite3.DatabaseError:
        return []
    finally:
        lien.close()


def son(chemin):
    infos = im.analyser(chemin)
    return infos['md5'] if infos else None


par_taille = collections.defaultdict(list)
for f, s in fichiers(musique):
    par_taille[s.st_size].append(f)

# Les sons de la musique actuelle : la liste de la tour, si le fichier n'a pas changé depuis
CHANSONS = 'SELECT chemin, taille, date, md5 FROM chansons'
sons, a_relire = set(), collections.defaultdict(list)
for r in lignes(musique / '.import/chansons.db', CHANSONS, 'mode=ro'):
    f = musique / os.fsdecode(r['chemin'])
    if f.is_file():
        s = f.stat()
        if (s.st_size, s.st_mtime_ns) == (r['taille'], r['date']):
            sons.add(r['md5'])
        else:
            a_relire[r['md5']].append(f)

vieux_sons = {(os.fsdecode(r['chemin']), r['taille'], r['date']): r['md5'] for r in lignes(ancien / '.import/chansons.db', CHANSONS, 'mode=ro&immutable=1')}


def connu(md5):
    return bool(md5) and (md5 in sons or any(son(f) == md5 for f in a_relire.get(md5, ())))


def presente(f, s):
    relatif = str(f.relative_to(ancien))
    if connu(vieux_sons.get((relatif, s.st_size, s.st_mtime_ns))):
        return True, None
    if any(filecmp.cmp(f, g, shallow=False) for g in par_taille[s.st_size]):
        return True, None
    md5 = son(f)
    return connu(md5), md5


a_voir, autres = [], []
for f, s in fichiers(ancien):
    relatif = f.relative_to(ancien)
    if f.name.startswith('._') or s.st_size == 0:
        continue
    if f.suffix.lower() in im.EXTENSIONS:
        if not (relatif.parts[0] == '.import' and len(relatif.parts) > 1 and relatif.parts[1].startswith('tri-')):
            a_voir.append((f, s))
    elif relatif.parts[0] != '.import' and f.suffix.lower() not in IMAGES:
        autres.append(f)

manquantes = []
with concurrent.futures.ThreadPoolExecutor(4) as equipe:
    for n, ((f, s), (oui, md5)) in enumerate(zip(a_voir, equipe.map(lambda x: presente(*x), a_voir)), 1):
        if not oui:
            manquantes.append((f, md5))
        if n % 250 == 0:
            print(f'   ⏳ {n} sur {len(a_voir)}', flush=True)
    # Une meilleure version a pu la remplacer, ou c'était un doublon : la tour garde ces fichiers à part
    if any(md5 for _, md5 in manquantes):
        a_cote = [f for d in ('remplacees', 'doublons') for f, _ in fichiers(musique / '.import' / d) if f.suffix.lower() in im.EXTENSIONS] \
            if (musique / '.import').is_dir() else []
        print(f'   {len(manquantes)} à chercher dans les {len(a_cote)} mises de côté…', flush=True)
        gardes = set(equipe.map(son, a_cote)) - {None}
        manquantes = [(f, md5) for f, md5 in manquantes if md5 not in gardes]

absents = [f for f, _ in manquantes] + autres
print(f'   {len(a_voir)} anciennes chansons, {len(a_voir) - len(manquantes)} retrouvées dans ta musique.')
if absents:
    Path(rapport).write_text(''.join(f'{f.relative_to(ancien)}\n' for f in absents), 'utf-8', 'surrogateescape')
    for f in absents[:20]:
        print('   ⚠️ ' + str(f.relative_to(ancien)).encode('utf-8', 'replace').decode())
    print(f'   Fichiers pas retrouvés : {len(absents)}. La liste est dans {rapport}')
    sys.exit(3)
PY
}

verifier_chansons() {
  local dossier="$TEMP/ancienne" code=0
  mkdir "$dossier"
  sudo mount -o ro,noload "$ANCIENNE" "$dossier"
  comparer "$dossier" || code=$?
  sudo umount "$dossier"
  (( code != 3 )) || refuser "Des fichiers de l'ancien espace ne sont pas dans ta musique."
  (( code == 0 )) || refuser "Je n'ai pas pu comparer les chansons."
}

debrancher() {
  local b
  cd /
  while read -r b; do if [[ -n "$b" ]]; then REMETTRE+=("$b"); fi; done < <(lsblk -nro MOUNTPOINT "$DISQUE")
  ETAPE=debranche
  sudo systemctl stop conversion-dvd.path conversion-dvd.service jellyfin.service
  sudo systemctl stop mnt-films.mount     # pas « umount » : systemd doit savoir que c'est débranché avant de le rebrancher
  ! mountpoint -q "$FILMS" || { echo "❌ Le disque des films est occupé." >&2; exit 1; }
  # Tout ce qui est sur ce disque est débranché avant de toucher à ses partitions
  for b in "${REMETTRE[@]}"; do sudo umount "$b"; done
}

rebrancher() {
  local b
  for b in "${REMETTRE[@]}"; do if ! mountpoint -q "$b"; then sudo mount "$b"; fi; done
  if ! mountpoint -q "$FILMS"; then sudo systemctl start mnt-films.mount; fi
}

numero() { cat "/sys/class/block/${1##*/}/partition"; }

agrandir_films() {
  local neuve n_ancienne n_films
  n_ancienne=$(numero "$ANCIENNE")
  n_films=$(numero "$PART_FILMS")
  ETAPE=table
  sudo sfdisk -q --delete "$DISQUE" "$n_ancienne" "$n_films"
  echo "start=$DEBUT, size=$(( FIN - DEBUT )), type=linux" | sudo sfdisk -q --append "$DISQUE"
  sudo udevadm settle
  sudo partx -u "$DISQUE"
  sudo udevadm settle
  neuve=$(sudo sfdisk -J "$DISQUE" | python3 -Ic '
import json, sys
print(*[p["node"] for p in json.load(sys.stdin)["partitiontable"]["partitions"] if p["start"] == int(sys.argv[1])])' "$DEBUT")
  # Avant d'écrire : Linux doit voir exactement la nouvelle partition, sinon on écrirait à la mauvaise place
  if [[ ! -b "$neuve" || "$(cat "/sys/class/block/${neuve##*/}/start")" != "$DEBUT" || "$(cat "/sys/class/block/${neuve##*/}/size")" != "$(( FIN - DEBUT ))" ]]; then
    echo "❌ Linux ne voit pas la nouvelle partition." >&2; exit 1
  fi
  ETAPE=efface
  # Même identité qu'avant : rien à changer au démarrage
  sudo mkfs.ext4 -q -F -m 0 -L films-3 -U "$UUID_FILMS" "$neuve"
  sudo udevadm settle
}

fin() {
  local code=$?
  trap - EXIT
  set +e
  if [[ "$ETAPE" != rien ]]; then
    echo "❌ Ça n'a pas marché. Je rebranche tes films…" >&2
    if [[ "$ETAPE" = table ]]; then
      sudo sfdisk -q --wipe never "$DISQUE" <<< "$(cat "$TEMP/partitions.txt")"
      sudo udevadm settle
      sudo partx -u "$DISQUE"
      sudo udevadm settle
      echo "   Les partitions sont revenues comme avant, rien n'est effacé." >&2
    fi
    rebrancher
    sudo systemctl start "${SERVICES[@]}"
    if mountpoint -q "$FILMS"; then echo "   Tes films sont là." >&2; else echo "   ⚠️ $FILMS n'est pas revenu. Envoie-moi ce qui est écrit ici." >&2; fi
  fi
  if [[ -n "$TEMP" ]]; then
    if mountpoint -q "$TEMP/ancienne"; then sudo umount "$TEMP/ancienne"; fi
    rm -rf --one-file-system "$TEMP"
  fi
  exit "$code"
}

principal() {
  [[ "$(id -u)" != 0 ]] || refuser "Lance ce script avec ton utilisateur normal, pas avec sudo."
  [[ -f "$OUTIL" ]] || refuser "Il manque importer-musique, qui sert à comparer les chansons."
  verifier_repos
  sudo -v
  trouver_partitions
  verifier_places
  verifier_voisin_vide
  TEMP=$(mktemp -d)
  trap fin EXIT

  echo "▶ 1/3 Vérification des anciennes chansons ($ANCIENNE, rien n'est changé)"
  verifier_chansons

  echo "▶ 2/3 Suppression de l'ancien espace, et sa place va aux films (Jellyfin s'arrête une minute)"
  sudo -v
  verifier_repos
  verifier_voisin_vide
  sudo sfdisk -d "$DISQUE" | tee "$TEMP/partitions.txt" > "$HOME/partitions-avant-musique.txt"
  sudo tar -C "$VOISIN" --exclude=./lost+found -cf - . | cat > "$TEMP/dossiers.tar"      # ses dossiers vides et leurs droits
  debrancher
  agrandir_films
  sudo mount "$VOISIN"
  sudo tar -C "$VOISIN" -xpf "$TEMP/dossiers.tar"
  rebrancher
  sudo sed -i "/^# ancienne place de la musique.*$UUID_ANCIENNE/d" "$FSTAB"
  sudo systemctl daemon-reload
  sudo touch "$FILMS/.essai-disque"
  sudo rm "$FILMS/.essai-disque"
  sudo systemctl start "${SERVICES[@]}"
  ETAPE=rien

  echo "▶ 3/3 Vérification"
  systemctl is-active "${SERVICES[@]}" || true
  lsblk -o NAME,SIZE,LABEL,MOUNTPOINTS "$DISQUE"
  df -h "$FILMS" "$VOISIN" "$MUSIQUE"
  echo
  echo "✔ C'est fait! L'ancien espace musique est supprimé, et sa place est aux films. Ta musique n'a pas bougé."
}

principal "$@"
