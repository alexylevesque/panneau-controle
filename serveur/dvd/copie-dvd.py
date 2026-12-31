#!/usr/bin/python3 -I
"""Copie un DVD sur le disque des films, pour Jellyfin.

  copie-dvd auto       lancé par udev quand on met un disque : part la copie, sauf s'il est déjà copié ou déjà essayé
  copie-dvd copier     lancé par « auto », ou par le bouton « Copier » du panneau (page Maison > DVD)
  copie-dvd disque     ce qu'il y a dans le lecteur, en JSON, pour le panneau
  copie-dvd ouvrir     ouvre le tiroir (refusé pendant une copie)
  copie-dvd fermer     ferme le tiroir
  copie-dvd convertir  lancé par systemd quand une copie attend d'être convertie
  copie-dvd ajouter DOSSIER « Nom »   convertit une copie MKV déjà faite, après les disques en attente
  copie-dvd relancer   après une mise à jour : attend la fin de la vidéo en cours, puis relance la conversion
  copie-dvd garder-longue « Nom »   garde seulement la plus longue version d'un film, efface les autres et les bonus
  copie-dvd supprimer  efface pour toujours le film dont le chemin arrive par l'entrée (bouton « Supprimer » de Ciné)
  copie-dvd            affiche où c'est rendu

"""

import datetime
import fcntl
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

LECTEUR = os.environ.get('DVD_LECTEUR', '/dev/sr0')
FILMS = Path(os.environ.get('DVD_FILMS', '/mnt/films'))
ETAT = Path(os.environ.get('DVD_ETAT', '/var/lib/copie-dvd'))
MONTAGE = Path('/run/copie-dvd/disque')
TRAVAIL = FILMS / '.copie-dvd'
EN_COPIE = TRAVAIL / 'en-copie'
A_CONVERTIR = TRAVAIL / 'a-convertir'
ECHECS = TRAVAIL / 'echecs'
AJOUTS = TRAVAIL / 'ajouts'

GO = 1024 ** 3
MARGE = 5 * GO              # place à garder pour la version convertie
FRANCAIS = {'fr', 'fre', 'fra'}     # la langue mise en premier quand un DVD en a plusieurs
DECALAGE_MAX = 0.1          # secondes entre l'image et le son : en dessous, ça ne se voit pas
PATIENCE = 20 * 60          # secondes sans rien de nouveau : le disque est pris, on arrête
TITRE_MIN = 60              # secondes : on saute les menus et les logos
NOMS_VIDES = {'', 'dvd', 'dvdvideo', 'dvd video', 'dvd-video', 'video', 'cdrom', 'new', 'untitled', 'sans titre'}
EXT_VIDEO = {'.mp4', '.mkv', '.avi', '.mov', '.m4v', '.mpg', '.mpeg', '.vob', '.ts', '.m2ts', '.wmv', '.divx', '.webm'}

CDROM_DRIVE_STATUS = 0x5326    # linux/cdrom.h
# Un morceau (« cluster ») de MKV : son code, sa taille, parfois une somme de contrôle, puis son heure en millisecondes (longueur, valeur)
MORCEAU_MKV = re.compile(rb'\x1f\x43\xb6\x75.{1,8}?(?:\xbf\x84.{4})?\xe7([\x81-\x84].{4})', re.DOTALL)
FIN_MKV = 16 * 1024 ** 2    # assez pour contenir le dernier morceau
ETATS_LECTEUR = {1: 'vide', 2: 'ouvert', 3: 'lecture', 4: 'disque'}


class Refus(Exception):
    """Un problème à expliquer simplement à la personne."""


def dire(message):
    """Garde le dernier message pour « copie-dvd », et l'écrit dans le journal."""
    print(message, flush=True)
    ETAT.mkdir(parents=True, exist_ok=True)
    heure = datetime.datetime.now().strftime('%Y-%m-%d %H:%M')
    with open(ETAT / 'journal.txt', 'a', encoding='utf-8') as f:
        f.write(f'{heure}  {message}\n')


def lancer(*cmd):
    return subprocess.run([str(c) for c in cmd], capture_output=True, text=True, errors='replace')


def surveiller(cmd, dossier=None):
    """Lance MakeMKV, et l'arrête si rien ne s'écrit dans « dossier » pendant trop longtemps."""
    with tempfile.TemporaryFile('w+', errors='replace') as sortie:
        p = subprocess.Popen([str(c) for c in cmd], stdout=sortie, stderr=subprocess.STDOUT, start_new_session=True)
        avant, depuis = 0, time.monotonic()
        while True:
            try:
                p.wait(timeout=2)
                break
            except subprocess.TimeoutExpired:
                fait = taille_dossier(dossier) if dossier else 0
                if fait != avant:
                    avant, depuis = fait, time.monotonic()
                elif time.monotonic() - depuis > PATIENCE:
                    os.killpg(p.pid, signal.SIGKILL)    # MakeMKV et ses petits programmes
                    raise Refus(f'❌ Le disque ne répond plus depuis {PATIENCE // 60} minutes. Nettoie-le et réessaie.') from None
        sortie.seek(0)
        return subprocess.CompletedProcess(cmd, p.returncode, sortie.read(), '')


def taille_dossier(dossier):
    """Un fichier peut changer de nom pendant qu'on regarde : on le saute."""
    total = 0
    for p in dossier.rglob('*'):
        try:
            total += p.stat().st_size if p.is_file() else 0
        except OSError:
            continue
    return total


def ejecter():
    lancer('umount', MONTAGE)
    lancer('eject', LECTEUR)


# ---------- Le disque ----------


def dossier_sans_casse(parent, nom):
    return next((p for p in parent.iterdir() if p.is_dir() and p.name.upper() == nom), None)


def videos_du_disque(racine):
    return [p for p in sorted(racine.rglob('*')) if p.is_file() and p.suffix.lower() in EXT_VIDEO]


def beau_nom(etiquette):
    nom = re.sub(r'[_\s]+', ' ', etiquette or '').strip()
    nom = re.sub(r'[^\w \-\'().,&!]', '', nom).strip(' .')
    if nom.lower() in NOMS_VIDES:
        return 'DVD ' + datetime.datetime.now().strftime('%Y-%m-%d %Hh%M')
    return nom[:1].upper() + nom[1:].lower() if nom.isupper() else nom


def infos_disque():
    infos = {}
    for ligne in lancer('blkid', '-p', '-o', 'export', LECTEUR).stdout.splitlines():
        cle, _, valeur = ligne.partition('=')
        infos[cle] = valeur.replace('\\ ', ' ')
    return infos


def deja_copies():
    try:
        return json.loads((ETAT / 'copies.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def noter_copie(cle, dossiers):
    copies = deja_copies()
    copies[cle] = dossiers
    temp = ETAT / 'copies.json.tmp'
    temp.write_text(json.dumps(copies, ensure_ascii=False, indent=1), encoding='utf-8')
    temp.replace(ETAT / 'copies.json')


def monter():
    MONTAGE.mkdir(parents=True, exist_ok=True)
    lancer('umount', MONTAGE)
    # Presque tous les DVD ont les deux formats : si le noyau n'a pas UDF, ISO 9660 fait l'affaire.
    for systeme in ('udf', 'iso9660'):
        r = lancer('mount', '-t', systeme, '-o', 'ro,nosuid,nodev,noexec', LECTEUR, MONTAGE)
        if r.returncode == 0:
            return
    raise Refus(f'❌ Je n\'arrive pas à lire ce disque. ({r.stderr.strip()})')


def lire_infos(travail):
    return json.loads((travail / 'infos.json').read_text(encoding='utf-8'))


def ecrire_infos(travail, infos):
    temp = travail / 'infos.json.tmp'
    temp.write_text(json.dumps(infos, ensure_ascii=False), encoding='utf-8')
    temp.replace(travail / 'infos.json')


def deja_copie(infos, cle):
    """« attente » : copié, pas encore converti. « fini » : le film est dans Jellyfin."""
    if not infos.get('UUID'):
        return None
    if cle in [i['cle'] for i in infos_en_attente()]:
        return 'attente'
    dossiers = deja_copies().get(cle)
    return 'fini' if dossiers and all((FILMS / d).exists() for d in dossiers) else None


def infos_en_attente():
    """Les copies à convertir, dans l'ordre. Une copie peut finir pendant qu'on regarde : on la saute."""
    attente = []
    for dossier in (A_CONVERTIR, AJOUTS):
        for f in sorted(dossier.glob('*/infos.json')):
            try:
                attente.append(lire_infos(f.parent))
            except (OSError, ValueError):
                continue
    return attente


def cle_disque(infos):
    return f"{infos.get('UUID', '')}|{infos.get('LABEL', '')}"


def verifier_deja_copie(nom, infos, cle):
    deja = deja_copie(infos, cle)
    if deja == 'attente':
        raise Refus(f'👍 « {nom} » est déjà copié, sa conversion s\'en vient. Tu peux reprendre le disque.')
    if deja == 'fini':
        raise Refus(f'👍 « {nom} » est déjà copié. Pour le recopier, efface d\'abord son dossier dans {FILMS}.')


def verifier_place(nom, taille):
    if shutil.disk_usage(FILMS).free < taille + MARGE:
        raise Refus(f'❌ Plus assez de place sur le disque des films pour « {nom} ».')


def annoncer(nom, taille, dest, avec=''):
    """Écrit le message, et ce qu'il faut à la carte du panneau pour montrer le progrès."""
    dire(f'📀 Copie de « {nom} »{avec} ({taille / GO:.1f} Go)…')
    dest.mkdir(parents=True, exist_ok=True)
    noter_progres(nom, taille)


def noter_progres(nom, taille):
    EN_COPIE.mkdir(parents=True, exist_ok=True)
    temp = EN_COPIE / 'progres.json.tmp'
    temp.write_text(json.dumps({'nom': nom, 'taille': taille}, ensure_ascii=False), encoding='utf-8')
    temp.replace(EN_COPIE / 'progres.json')


def copier_fichiers(nom, dest, source):
    """Copie tout ce qu'il y a de vidéo sur le disque monté."""
    fichiers = [p for p in sorted(source.iterdir()) if p.is_file()] if source else videos_du_disque(MONTAGE)
    if not fichiers:
        raise Refus(f'❌ Il n\'y a pas de vidéo sur « {nom} ».')
    taille = sum(p.stat().st_size for p in fichiers)
    verifier_place(nom, taille)
    annoncer(nom, taille, dest)
    for p in fichiers:
        cible = dest / 'VIDEO_TS' / p.name.upper() if source else dest / 'fichiers' / p.relative_to(MONTAGE)
        cible.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(p, cible)


def titres_makemkv(source):
    """{numéro du titre sur le DVD: (numéro chez MakeMKV, taille)}"""
    titres = {}
    for ligne in surveiller(['makemkvcon', '-r', f'--minlength={TITRE_MIN}', 'info', source]).stdout.splitlines():
        if m := re.match(r'TINFO:(\d+),(\d+),\d+,"(.*)"', ligne):
            titres.setdefault(m[1], {})[m[2]] = m[3]
    return {int(t['24']): (n, int(t['11'])) for n, t in titres.items() if '24' in t and '11' in t}


def copier_makemkv(nom, dest):
    """Copie le film avec MakeMKV. Faux si le disque a plusieurs films, ou un film en plusieurs versions : la copie
    normale garde alors tout, et la conversion fait le tri."""
    if not shutil.which('makemkvcon'):
        raise RuntimeError('il n\'est pas installé')
    films = titres_a_convertir(MONTAGE)
    if len(films) != 1 or len(films[0]['versions']) != 1:
        return False
    film = films[0]
    minimum, taille = duree_minimum(film), taille_du_film(film)
    lancer('umount', MONTAGE)
    lancer('modprobe', 'sg')        # MakeMKV en a besoin pour voir le lecteur
    source = f'dev:{LECTEUR}' if Path(LECTEUR).is_block_device() else f'iso:{LECTEUR}'
    if minimum and taille:
        # Un seul titre est assez long : pas besoin de faire lire le disque deux fois pour le trouver.
        verifier_place(nom, taille)
        annoncer(nom, taille, dest, ' avec MakeMKV')
        if extraire(source, 0, minimum, film['secondes'], dest):
            return True
        print('copie directe ratée : je cherche le titre avec MakeMKV', flush=True)
        shutil.rmtree(dest, ignore_errors=True)
    titre = titres_makemkv(source).get(film['versions'][0]['numero'])
    if not titre:
        raise RuntimeError('il ne trouve pas le film')
    numero, taille = titre
    verifier_place(nom, taille)
    annoncer(nom, taille, dest, ' avec MakeMKV')
    if not extraire(source, numero, TITRE_MIN, film['secondes'], dest):
        raise RuntimeError('la copie n\'est pas complète')
    return True


def extraire(source, numero, minimum, secondes, dest):
    """Copie un titre dans « source.mkv ». Faux si la copie n'est pas complète."""
    r = surveiller(['makemkvcon', '-r', f'--minlength={minimum}', 'mkv', source, numero, dest], dest)
    fichiers = list(dest.glob('*.mkv'))
    if len(fichiers) != 1 or not bonne_duree(duree(fichiers[0]), secondes):
        print(r.stdout[-2000:], flush=True)
        return False
    fichiers[0].rename(dest / 'source.mkv')
    return True


def duree_minimum(film):
    """Une durée que seul le film dépasse, ou None si un autre titre est presque aussi long."""
    if film['secondes'] - film['autre'] < max(60, 0.02 * film['secondes']):
        return None
    return max(TITRE_MIN, int((film['secondes'] + film['autre']) / 2))


def taille_du_film(film):
    """La taille sur le disque, d'après les morceaux du film. Le MKV est à peu près pareil."""
    vts, *morceaux = film['versions'][0]['image']
    source = dossier_sans_casse(MONTAGE, 'VIDEO_TS')
    fichiers = sum(p.stat().st_size for p in source.iterdir()
                   if re.fullmatch(rf'VTS_{int(vts):02d}_[1-9]\.VOB', p.name.upper()))
    film = sum(int(fin) - int(debut) + 1 for debut, fin in morceaux) * 2048
    return min(film, fichiers) if film > 0 else fichiers


def copier_disque(nom, dest):
    """Remplit « dest », et dit où la copie doit attendre sa conversion."""
    monter()
    source = dossier_sans_casse(MONTAGE, 'VIDEO_TS')
    if source:
        if not shutil.which('lsdvd'):
            raise Refus('❌ Il manque le programme lsdvd. Installe-le, puis réessaie.')
        try:
            if copier_makemkv(nom, dest):
                return AJOUTS
        except RuntimeError as e:
            dire(f'⚠️ MakeMKV n\'a pas marché pour « {nom} » ({e}). Je fais la copie normale.')
        shutil.rmtree(dest, ignore_errors=True)
        monter()
    copier_fichiers(nom, dest, source)
    return A_CONVERTIR


def copier():
    if not os.path.ismount(FILMS):
        raise Refus(f'❌ Le disque des films ({FILMS}) n\'est pas branché. Rien n\'a été copié.')
    infos = infos_disque()
    if not infos.get('TYPE'):
        raise Refus('❌ Ce disque est vide, ou ce n\'est pas un disque de vidéos (un CD de musique, par exemple).')
    nom = beau_nom(infos.get('LABEL'))
    cle = cle_disque(infos)
    verifier_deja_copie(nom, infos, cle)

    shutil.rmtree(EN_COPIE, ignore_errors=True)
    noter_progres(nom, 0)       # la carte montre « Analyse » tant que rien n'est copié
    dest = EN_COPIE / 'disque'
    try:
        attente = copier_disque(nom, dest)
    except Refus:
        shutil.rmtree(EN_COPIE, ignore_errors=True)
        raise
    except OSError as e:
        shutil.rmtree(EN_COPIE, ignore_errors=True)
        raise Refus(f'❌ Le disque « {nom} » se lit mal. Nettoie-le et réessaie. ({e.strerror})') from e

    ecrire_infos(dest, {'nom': nom, 'cle': cle})
    attente.mkdir(parents=True, exist_ok=True)
    dest.rename(attente / datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
    shutil.rmtree(EN_COPIE, ignore_errors=True)
    dire(f'✔ « {nom} » est copié, tu peux reprendre le disque. Il reste à le convertir pour la télé.')
    if attente == AJOUTS:
        lancer('systemctl', 'start', '--no-block', 'conversion-dvd.service')


def auto():
    """Part la copie d'un disque qu'on vient de mettre. Le tiroir peut se refermer tout seul après une copie, et le
    lecteur se manifeste plusieurs fois : on ne prend donc jamais deux fois de suite le même disque."""
    for _ in range(15):
        infos = infos_udev()
        if infos['pret'] and infos['TYPE'] and etat_lecteur() == 'disque':
            break
        time.sleep(2)
    else:
        return
    cle = cle_disque(infos)
    if service_actif('copie-dvd.service') or makemkv_en_cours() or deja_copie(infos, cle):
        return
    dernier = ETAT / 'dernier-auto.txt'
    if dernier.exists() and dernier.read_text(encoding='utf-8') == cle:
        return      # déjà essayé : le bouton Copier reste là pour recommencer
    ETAT.mkdir(parents=True, exist_ok=True)
    dernier.write_text(cle, encoding='utf-8')
    lancer('systemctl', 'start', '--no-block', 'copie-dvd.service')


# ---------- La carte DVD du panneau (sans être root : le groupe cdrom suffit) ----------

def etat_lecteur():
    """Demande au lecteur sans fermer le tiroir ni déranger le disque."""
    try:
        fd = os.open(LECTEUR, os.O_RDONLY | os.O_NONBLOCK)
    except PermissionError:
        return 'interdit'
    except OSError:
        return 'absent'
    try:
        return ETATS_LECTEUR.get(fcntl.ioctl(fd, CDROM_DRIVE_STATUS, 0x7fffffff), 'vide')
    except OSError:
        return 'vide'
    finally:
        os.close(fd)


def infos_udev():
    """Le système a déjà lu l'étiquette du disque : on la prend là, pour ne pas faire tourner le disque à chaque fois."""
    infos = {}
    for ligne in lancer('udevadm', 'info', '-q', 'property', '-n', LECTEUR).stdout.splitlines():
        cle, _, valeur = ligne.partition('=')
        infos[cle] = valeur
    etiquette = infos.get('ID_FS_LABEL_ENC') or infos.get('ID_FS_LABEL', '')
    return {
        'pret': infos.get('ID_CDROM_MEDIA') == '1',
        'TYPE': infos.get('ID_FS_TYPE', ''),
        'UUID': infos.get('ID_FS_UUID', ''),
        'LABEL': re.sub(r'\\x([0-9a-f]{2})', lambda m: chr(int(m[1], 16)), etiquette).strip(),
    }


def service_actif(nom):
    return lancer('systemctl', 'show', '-p', 'ActiveState', '--value', nom).stdout.strip() in ('activating', 'active')


def copie_en_cours():
    if not service_actif('copie-dvd.service'):
        return None
    try:
        progres = json.loads((EN_COPIE / 'progres.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {'nom': 'Analyse du disque…', 'pct': 0}      # la copie commence
    fait = taille_dossier(EN_COPIE / 'disque')
    if not fait:
        return {'nom': f'Analyse de « {progres["nom"]} »…', 'pct': 0}
    return {'nom': progres['nom'], 'pct': min(99, int(100 * fait / max(1, progres['taille'])))}


def makemkv_en_cours():
    return lancer('pgrep', '-x', 'makemkvcon').returncode == 0


def secondes_converties():
    """Où est rendue la conversion : l'heure du dernier morceau écrit dans le MKV. Rien à demander à ffmpeg."""
    try:
        fichiers = [*A_CONVERTIR.glob('*/titre-*.mkv'), *A_CONVERTIR.glob('*/converti.mkv')]
        with open(max(fichiers, key=lambda p: p.stat().st_mtime), 'rb') as f:
            f.seek(max(0, f.seek(0, os.SEEK_END) - FIN_MKV))
            fin = f.read()
    except (OSError, ValueError):   # pas encore commencé, ou tout juste rangé
        return 0
    morceaux = MORCEAU_MKV.findall(fin)
    return int.from_bytes(morceaux[-1][1:1 + (morceaux[-1][0] & 0x0f)], 'big') // 1000 if morceaux else 0


def disque():
    """Tout ce que la carte DVD montre."""
    r = {'attente': [i['nom'] for i in infos_en_attente()], 'conversion': conversion_en_cours(),
         'converti': secondes_converties(), 'journal': journal()[-6:]}
    copie = copie_en_cours()
    if copie:
        return {**r, 'etat': 'copie', 'copie': copie}
    if makemkv_en_cours():
        return {**r, 'etat': 'makemkv'}
    r['etat'] = etat_lecteur()
    if r['etat'] != 'disque':
        return r
    infos = infos_udev()
    if not infos['pret']:
        return {**r, 'etat': 'lecture'}
    if not infos['TYPE']:
        return {**r, 'etat': 'illisible'}
    sans_nom = infos['LABEL'].replace('_', ' ').strip().lower() in NOMS_VIDES
    return {**r, 'nom': 'DVD sans nom' if sans_nom else beau_nom(infos['LABEL']),
            'deja': deja_copie(infos, cle_disque(infos))}


def tiroir(ouvrir):
    if copie_en_cours() or makemkv_en_cours():
        raise Refus('Une copie est en cours. Attends qu\'elle finisse.')
    r = lancer('eject', *([] if ouvrir else ['-t']), LECTEUR)
    if r.returncode:
        raise Refus(f'Le tiroir ne répond pas. ({r.stderr.strip()[-200:]})')


# ---------- La conversion ----------

def titres_du_dvd(dossier):
    """Les titres à garder. Les versions d'un même film (une par langue, souvent) sont ensemble dans « versions »."""
    r = lancer('lsdvd', '-v', '-c', '-d', '-Oj', dossier)
    try:
        pistes = json.loads(r.stdout)['track']
    except (ValueError, KeyError) as e:
        raise RuntimeError('lsdvd : ' + (r.stderr.strip()[-300:] or 'pas de réponse')) from e
    groupes, longueurs = {}, {p['ix']: p['length'] for p in pistes}
    for p in pistes:
        if p['length'] >= TITRE_MIN:
            # Même durée et mêmes chapitres à la milliseconde près : c'est le même film.
            film = (p['length'], *(c['length'] for c in p.get('chapter', [])))
            image = (p['vts'], *((c['first_sector'], c['last_sector']) for c in p.get('cell', [])))
            groupes.setdefault(film, []).append({'numero': p['ix'], 'image': image})
    titres = []
    for film, v in groupes.items():
        numeros = {x['numero'] for x in v}
        autre = max((s for n, s in longueurs.items() if n not in numeros), default=0)     # le plus long des autres titres
        titres.append({'secondes': film[0], 'chapitres': film[1:], 'versions': v, 'autre': autre})
    return sans_tout_lire(titres)


def sans_tout_lire(titres):
    """Certains DVD ont un titre « tout lire » qui répète les autres : on garde seulement celui-là."""
    if len(titres) < 3:
        return titres
    long = max(titres, key=lambda t: t['secondes'])
    reste = sum(t['secondes'] for t in titres) - long['secondes']
    return [long] if abs(reste - long['secondes']) <= 0.03 * long['secondes'] else titres


def meme_film(long, court):
    """Vrai pour deux versions d'un film (cinéma et non censurée), faux pour deux films différents."""
    if court['secondes'] < max(75 * 60, 0.75 * long['secondes']):
        return False
    # Les deux versions se partagent souvent les mêmes morceaux du disque...
    vts, *morceaux = court['versions'][0]['image']
    vts_long, *morceaux_long = long['versions'][0]['image']
    if vts == vts_long and len(set(morceaux) & set(morceaux_long)) >= max(1, 0.3 * len(morceaux)):
        return True
    # ... sinon, elles ont plusieurs chapitres de la même durée, dans le même ordre.
    pareils = chapitres_pareils(long['chapitres'], court['chapitres'])
    return pareils >= max(4, len(court['chapitres']) / 3)


def chapitres_pareils(a, b):
    """Combien de chapitres se suivent dans le même ordre avec la même durée, à une demi-seconde près."""
    avant = [0] * (len(b) + 1)
    for x in a:
        ligne = [0]
        for j, y in enumerate(b):
            ligne.append(avant[j] + 1 if abs(x - y) <= 0.5 else max(avant[j + 1], ligne[j]))
        avant = ligne
    return avant[-1]


def sans_versions_courtes(travail, titres):
    """Garde la version longue d'un film, sauf si seule la courte est en français. titres : la plus longue en premier."""
    def en_francais(t):
        return any(genre == 'audio' and langue in FRANCAIS
                   for v in t['versions'] for genre, _, _, langue in pistes_du_titre(travail, v['numero']))
    gardes = []
    for t in titres:
        long = next((g for g in gardes if meme_film(g, t)), None)
        if long is None or (en_francais(t) and not en_francais(long)):
            gardes.append(t)
        else:
            print(f'version courte sautée : {t["secondes"] / 60:.0f} minutes', flush=True)
    return gardes


def duree(fichier):
    r = lancer('ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', fichier)
    try:
        return float(r.stdout.strip())
    except ValueError:
        return 0.0


def nouveau_dossier(nom):
    n, dossier = 1, FILMS / nom
    while dossier.exists():
        n += 1
        dossier = FILMS / f'{nom} ({n})'
    return dossier


def ranger(temp, nom, suffixe):
    """Met le fichier fini dans son dossier d'un seul coup, pour que Jellyfin ne voie jamais un film à moitié."""
    dossier = nouveau_dossier(nom)
    prepare = TRAVAIL / 'pret'
    shutil.rmtree(prepare, ignore_errors=True)
    prepare.mkdir()
    temp.rename(prepare / (dossier.name + suffixe))
    prepare.rename(dossier)
    return dossier.name


def ranger_bonus(temp, film):
    """Jellyfin montre le contenu du dossier « extras » avec le film, pas comme un film à part."""
    extras = FILMS / film / 'extras'
    extras.mkdir(exist_ok=True)
    n = 1
    while (extras / f'Bonus {n}.mkv').exists():
        n += 1
    temp.rename(extras / f'Bonus {n}.mkv')
    return film


def nombre_de_films(durees):
    """Combien des vidéos (la plus longue en premier) sont des films ou des épisodes. Les suivantes sont des bonus."""
    if not durees or durees[0] < 40 * 60:
        return len(durees)      # des épisodes courts ou des vidéos maison : tout est important
    return sum(1 for d in durees if d >= 35 * 60 or d >= 0.45 * durees[0])


def regrouper(dossiers):
    """Range avec leur film les bonus qu'une ancienne version avait mis à part (« Film 1 », « Film 2 »…)."""
    base = re.sub(r' \d+$', '', dossiers[0])
    fichiers = {d: FILMS / d / f'{d}.mkv' for d in dossiers}
    if len(dossiers) < 2 or not all(re.fullmatch(re.escape(base) + r' \d+', d) and f.exists() for d, f in fichiers.items()):
        return dossiers
    durees = {d: duree(f) for d, f in fichiers.items()}
    ordre = sorted(dossiers, key=lambda d: -durees[d])
    films = nombre_de_films([durees[d] for d in ordre])
    if films == len(ordre) or not all(durees.values()):
        return dossiers
    garde = sorted(ordre[:films])
    for d in ordre[films:]:
        ranger_bonus(fichiers[d], ordre[0])
        retirer_vide(FILMS / d)
    if films == 1 and not (FILMS / base).exists():
        fichiers[garde[0]].rename(FILMS / garde[0] / f'{base}.mkv')
        (FILMS / garde[0]).rename(FILMS / base)
        garde = [base]
    dire(f'🧹 « {base} » : {len(ordre) - films} bonus rangés avec le film.')
    return garde


def retirer_vide(dossier):
    try:
        dossier.rmdir()
    except OSError:
        pass        # il reste quelque chose dedans : on n'efface rien


def regrouper_anciens():
    for cle, dossiers in deja_copies().items():
        nouveaux = regrouper(dossiers) if dossiers else dossiers
        if nouveaux != dossiers:
            noter_copie(cle, nouveaux)


def demander_version_longue(nom):
    """Note la demande : la conversion s'en occupe quand le disque est fini, pour ne pas jouer dans les mêmes fichiers."""
    demandes = lire_demandes()
    (ETAT / 'garder-longue.json').write_text(json.dumps(sorted({*demandes, nom}), ensure_ascii=False), encoding='utf-8')


def lire_demandes():
    try:
        return json.loads((ETAT / 'garder-longue.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return []


def traiter_demandes():
    demandes = lire_demandes()
    for nom in list(demandes):
        for cle, dossiers in deja_copies().items():
            if dossiers and all(re.fullmatch(re.escape(nom) + r'( \d+)?', d) for d in dossiers):
                noter_copie(cle, garder_longue(nom, dossiers))
                demandes.remove(nom)
                (ETAT / 'garder-longue.json').write_text(json.dumps(demandes, ensure_ascii=False), encoding='utf-8')
                break


def garder_longue(nom, dossiers):
    """Efface les versions courtes et les bonus, seulement après avoir vérifié que la longue est là jusqu'au bout."""
    fichiers = {d: FILMS / d / f'{d}.mkv' for d in dossiers}
    durees = {d: duree(f) for d, f in fichiers.items()}
    longue = max(dossiers, key=lambda d: durees[d])
    try:
        fin = reperes(fichiers[longue])['video', 0][1]
    except (RuntimeError, KeyError):
        fin = 0
    if durees[longue] < 40 * 60 or not bonne_duree(fin, durees[longue]):
        dire(f'⚠️ « {nom} » : la version longue n\'est pas complète, je n\'ai rien effacé.')
        return dossiers
    for d in dossiers:
        if d != longue:
            fichiers[d].unlink(missing_ok=True)
            retirer_vide(FILMS / d)
    extras = FILMS / longue / 'extras'
    for bonus in extras.glob('Bonus *.mkv'):
        bonus.unlink()
    retirer_vide(extras)
    if not (FILMS / nom).exists():
        fichiers[longue].rename(FILMS / longue / f'{nom}.mkv')
        (FILMS / longue).rename(FILMS / nom)
        longue = nom
    dire(f'🧹 « {nom} » : version longue gardée ({max(durees.values()) / 60:.0f} minutes), le reste est effacé.')
    return [longue]


def verifier(sortie, secondes, r):
    obtenu = duree(sortie) if sortie.exists() else 0
    if r.returncode or not bonne_duree(obtenu, secondes):
        raise RuntimeError(f'{sortie.stem} : {obtenu:.0f} s au lieu de {secondes:.0f} s. {r.stderr.strip()[-300:]}')


def bonne_duree(obtenu, secondes):
    return abs(obtenu - secondes) <= max(5, 0.02 * secondes)


# H.264 + AAC : la télé le lit directement, la tour n'a pas à convertir pendant l'écoute.
REGLAGES_VIDEO = ('-vf', 'bwdif=mode=send_frame:deint=interlaced',
                  '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p',
                  '-c:a', 'aac', '-b:a', '256k', '-c:s', 'copy')


def convertir_titre(video_ts, titre, secondes, sortie):
    r = lancer('ffmpeg', '-nostdin', '-v', 'error', '-y', '-f', 'dvdvideo', '-title', titre, '-i', video_ts,
               '-map', '0:v:0', '-map', '0:a?', '-map', '0:s?',
               *REGLAGES_VIDEO, sortie)
    verifier(sortie, secondes, r)


def pistes_du_titre(travail, numero):
    """[(genre, position dans son genre, code du DVD, langue)] du son et des sous-titres d'un titre."""
    r = lancer('ffprobe', '-v', 'error', '-f', 'dvdvideo', '-title', numero, '-of', 'json',
               '-show_entries', 'stream=codec_type,id:stream_tags=language', travail)
    pistes, rang = [], {'audio': 0, 'subtitle': 0}
    for flux in json.loads(r.stdout or '{}').get('streams', []):
        genre = flux.get('codec_type')
        if genre in rang:
            pistes.append((genre, rang[genre], flux.get('id'), flux.get('tags', {}).get('language', '')))
            rang[genre] += 1
    return pistes


def choisir_pistes(versions, pistes, base):
    """[(genre, version, position, langue)] à mettre dans le film : chaque langue une fois, le français d'abord."""
    ordre = sorted(versions, key=lambda v: v['numero'] != base)     # celles déjà converties en premier
    choix, codes, langues = [], set(), {}
    for v in ordre:
        for genre, position, code, langue in pistes[v['numero']]:
            ailleurs = langues.get((genre, langue), v['numero']) != v['numero']
            if (v['image'][0], genre, code) in codes or (langue and ailleurs):
                continue
            codes.add((v['image'][0], genre, code))
            langues.setdefault((genre, langue), v['numero'])
            choix.append((genre, v['numero'], position, langue))
    return sorted(choix, key=lambda c: (c[0], c[3] not in FRANCAIS))


def choisir_voulu(titre, pistes):
    """La version en français si elle existe, sinon la première qui a du son."""
    def rang(v):
        sons = {langue for genre, _, _, langue in pistes[v['numero']] if genre == 'audio'}
        return (not FRANCAIS & sons, not sons)
    return min(titre['versions'], key=rang)


def est_converti(travail, numero, secondes):
    fichier = travail / f'titre-{numero}.mkv'
    return fichier.exists() and bonne_duree(duree(fichier), secondes)


def convertir_une_fois(travail, numero, secondes):
    fichier = travail / f'titre-{numero}.mkv'
    if not est_converti(travail, numero, secondes):
        convertir_titre(travail, numero, secondes, fichier)
    return fichier


def assembler(travail, base, choix, secondes):
    """Refait le fichier avec toutes les langues, sans reconvertir l'image."""
    sortie = travail / f'complet-{base}.mkv'
    autres = sorted({numero for _, numero, _, _ in choix if numero != base})
    cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', travail / f'titre-{base}.mkv']
    for numero in autres:
        cmd += ['-f', 'dvdvideo', '-title', numero, '-i', travail]
    cmd += ['-map', '0:v:0', '-c:v', 'copy', '-c:s', 'copy']
    sons = 0
    for genre, numero, position, langue in choix:
        entree = 0 if numero == base else 1 + autres.index(numero)
        cmd += ['-map', f'{entree}:{genre[0]}:{position}']
        if genre == 'audio':
            if entree == 0:
                cmd += [f'-c:a:{sons}', 'copy']
            else:
                cmd += [f'-c:a:{sons}', 'aac', f'-b:a:{sons}', '256k']
            cmd += [f'-disposition:a:{sons}', '0' if sons else 'default']
            if langue:
                cmd += [f'-metadata:s:a:{sons}', f'language={langue}']
            sons += 1
    verifier(sortie, secondes, lancer(*cmd, sortie))
    controler_decalage(travail, sortie, base, [c for c in choix if c[0] == 'audio'])
    return sortie


def reperes(*source):
    """{(genre, position): (début, fin)} en secondes, de l'image et de chaque son."""
    r = lancer('ffprobe', '-v', 'error', *source, '-show_entries', 'packet=codec_type,stream_index,pts_time', '-of', 'json')
    temps = {}
    for p in json.loads(r.stdout or '{}').get('packets', []):
        if 'pts_time' in p and p['codec_type'] in ('video', 'audio'):
            temps.setdefault((p['codec_type'], p['stream_index']), []).append(float(p['pts_time']))
    if not temps:
        raise RuntimeError('impossible de vérifier le son')
    zero = min(min(t) for t in temps.values())
    rang, resultat = {'video': 0, 'audio': 0}, {}
    for genre, flux in sorted(temps):
        t = temps[genre, flux]
        resultat[genre, rang[genre]] = (min(t) - zero, max(t) - zero)
        rang[genre] += 1
    return resultat


def controler_decalage(travail, sortie, base, sons):
    """Compare avec le DVD : l'image et chaque son ajouté doivent commencer et finir au même moment."""
    fini = reperes(sortie)
    for numero in sorted({n for _, n, _, _ in sons if n != base}):
        dvd = reperes('-f', 'dvdvideo', '-title', numero, travail)
        paires = [(fini['video', 0], dvd['video', 0])]
        paires += [(fini['audio', i], dvd['audio', c[2]]) for i, c in enumerate(sons) if c[1] == numero]
        ecart = max(abs(a - b) for x, y in paires for a, b in zip(x, y))
        print(f'titre {numero} : écart de {ecart:.3f} s avec le DVD', flush=True)
        if ecart > DECALAGE_MAX:
            raise RuntimeError(f'le son du titre {numero} serait décalé de {ecart:.2f} s')


def garder_langues(choix, langues):
    """Enlève le son des autres langues, sauf si le film n'aurait plus de son du tout."""
    garde = [c for c in choix if c[0] != 'audio' or c[3] in langues]
    return garde if any(c[0] == 'audio' for c in garde) else choix


def fabriquer(travail, titre, langues=None):
    """Convertit un titre une seule fois, même si le DVD l'a en plusieurs versions."""
    versions, secondes = titre['versions'], titre['secondes']
    pistes = {v['numero']: pistes_du_titre(travail, v['numero']) for v in versions}
    voulu = choisir_voulu(titre, pistes)
    # Une autre version déjà convertie fait l'affaire si son image vient des mêmes secteurs du disque.
    base = next((v['numero'] for v in versions
                 if v['image'] == voulu['image'] and est_converti(travail, v['numero'], secondes)), voulu['numero'])
    fichier = convertir_une_fois(travail, base, secondes)
    choix = choisir_pistes(versions, pistes, base)
    if langues:
        choix = garder_langues(choix, langues)
    deja = [(genre, base, position, langue) for genre, position, _, langue in pistes[base]]
    if choix == sorted(deja, key=lambda c: c[0]):
        return fichier
    try:
        return assembler(travail, base, choix, secondes)
    except (RuntimeError, KeyError) as e:
        # Jamais de son décalé : on garde plutôt la version voulue, telle qu'elle est sur le DVD.
        print(f'langues non regroupées : {e}', flush=True)
        return convertir_une_fois(travail, voulu['numero'], secondes)


def cle_titre(titre):
    return str(titre['versions'][0]['numero'])


def titres_a_convertir(travail):
    """Le film seulement : ni les bonus, ni la version courte. Un disque d'épisodes ou de vidéos courtes est gardé au complet."""
    titres = sorted(titres_du_dvd(travail), key=lambda t: -t['secondes'])
    films = titres[:nombre_de_films([t['secondes'] for t in titres])]
    return sans_versions_courtes(travail, films)


def convertir_dvd(travail, infos):
    """Range chaque vidéo dès qu'elle est prête, la plus longue en premier. Après une panne, reprend où c'était rendu."""
    nom, faits = infos['nom'], infos.setdefault('faits', {})    # numéro du titre -> dossier dans les films
    titres = titres_a_convertir(travail)
    ordre = sorted(int(cle_titre(t)) for t in titres)
    rates = []
    for rang, titre in enumerate(titres, 1):
        if cle_titre(titre) in faits:
            continue
        dire(f'⏳ Conversion de « {nom} » ({rang} de {len(titres)}, {titre["secondes"] / 60:.0f} minutes de vidéo)…')
        try:
            temp = fabriquer(travail, titre, infos.get('langues'))
        except RuntimeError as e:
            rates.append(str(e))
            continue
        faits[cle_titre(titre)] = ranger(temp, nom if len(titres) == 1 else f'{nom} {ordre.index(int(cle_titre(titre))) + 1}', '.mkv')
        ecrire_infos(travail, infos)
    if rates and not faits:
        raise RuntimeError(rates[0])
    if rates:
        dire(f'⚠️ « {nom} » : {len(rates)} vidéo(s) impossible(s) à convertir ({rates[0]}).')
    return regrouper(sorted(set(faits.values()))) if faits else []


def ajouter(dossier, nom):
    """Prend le plus gros MKV du dossier. L'original reste où il est."""
    verifier_disque_films()
    while lancer('pgrep', '-x', 'makemkvcon').returncode == 0:
        time.sleep(10)      # la copie n'est pas finie
    fichiers = sorted(Path(dossier).glob('*.mkv'), key=lambda p: p.stat().st_size)
    if not fichiers or not duree(fichiers[-1]):
        raise Refus(f'❌ Pas de film complet dans {dossier}. Fais la copie, puis réessaie.')
    taille = fichiers[-1].stat().st_size
    if shutil.disk_usage(FILMS).free < taille + MARGE:
        raise Refus(f'❌ Plus assez de place sur le disque des films pour « {nom} ».')
    quand = datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    prepare = TRAVAIL / f'ajout-{quand}'
    prepare.mkdir(parents=True)
    try:
        shutil.copyfile(fichiers[-1], prepare / 'source.mkv')
    except OSError as e:
        shutil.rmtree(prepare, ignore_errors=True)
        raise Refus(f'❌ Je n\'arrive pas à copier « {nom} ». ({e.strerror})') from e
    ecrire_infos(prepare, {'nom': beau_nom(nom), 'cle': f'mkv|{nom}|{taille}'})
    AJOUTS.mkdir(exist_ok=True)
    prepare.rename(AJOUTS / quand)
    dire(f'📥 « {nom} » est ajouté. Il sera converti après les disques en attente.')
    relancer()


def prendre_ajouts():
    """Les ajouts attendent à part : une ancienne version encore en marche ne saurait pas les convertir."""
    if AJOUTS.is_dir():
        A_CONVERTIR.mkdir(exist_ok=True)
        for a in AJOUTS.iterdir():
            a.rename(A_CONVERTIR / a.name)


def convertir_mkv(travail, infos):
    source, sortie = travail / 'source.mkv', travail / 'converti.mkv'
    secondes = duree(source)
    dire(f'⏳ Conversion de « {infos["nom"]} » (1 de 1, {secondes / 60:.0f} minutes de vidéo)…')
    r = lancer('ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index:stream_tags=language',
               '-of', 'json', source)
    langues = [f.get('tags', {}).get('language', '') for f in json.loads(r.stdout or '{}').get('streams', [])]
    sons = sorted(range(len(langues)), key=lambda i: langues[i] not in FRANCAIS)
    pistes = [x for i in sons for x in ('-map', f'0:a:{i}')]
    defaut = ['-disposition:a', '0', '-disposition:a:0', 'default'] if sons else []
    verifier(sortie, secondes, lancer(
        'ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', source, '-map', '0:v:0', *pistes, '-map', '0:s?',
        *REGLAGES_VIDEO, *defaut, sortie))
    return [ranger(sortie, infos['nom'], '.mkv')]


def convertir_disque(travail):
    infos = lire_infos(travail)
    if (travail / 'source.mkv').is_file():
        dossiers = convertir_mkv(travail, infos)
    elif (travail / 'VIDEO_TS').is_dir():
        dossiers = convertir_dvd(travail, infos)
    else:
        dossiers = [ranger(p, beau_nom(p.stem), p.suffix.lower()) for p in videos_du_disque(travail / 'fichiers')]
    if not dossiers:
        raise RuntimeError('aucune vidéo dans la copie')
    noter_copie(infos['cle'], dossiers)
    shutil.rmtree(travail)
    dire(f'✔ « {infos["nom"]} » est complet dans Jellyfin.')


def verifier_disque_films():
    if not os.path.ismount(FILMS):
        raise Refus(f'❌ Le disque des films ({FILMS}) n\'est pas branché.')


def essayer_demandes():
    try:
        traiter_demandes()
    except Exception as e:  # une demande ratée ne doit pas arrêter les conversions
        dire(f'⚠️ Une demande « garder-longue » a raté ({e}).')


def convertir():
    if not TRAVAIL.is_dir():
        raise Refus(f'❌ Rien à convertir, ou le disque des films ({FILMS}) n\'est pas branché.')
    A_CONVERTIR.mkdir(parents=True, exist_ok=True)
    regrouper_anciens()
    essayer_demandes()
    prendre_ajouts()
    while attente := sorted(A_CONVERTIR.iterdir()):
        travail = attente[0]
        try:
            convertir_disque(travail)
        except Exception as e:  # une copie ratée ne doit pas bloquer les suivantes
            ECHECS.mkdir(exist_ok=True)
            travail.rename(ECHECS / travail.name)
            dire(f'❌ La conversion a raté ({e}). La copie du disque est gardée dans {ECHECS / travail.name}.')
        essayer_demandes()
        prendre_ajouts()


def conversion_en_cours():
    """La dernière vidéo commencée, ou None si rien ne se convertit."""
    if lancer('systemctl', 'show', '-p', 'ActiveState', '--value', 'conversion-dvd.service').stdout.strip() != 'activating':
        return None
    return next((ligne for ligne in reversed(journal()) if '⏳' in ligne), None)


def relancer():
    """Pour prendre une nouvelle version sans perdre la vidéo en cours."""
    avant = conversion_en_cours()
    while avant and conversion_en_cours() == avant:
        time.sleep(5)
    lancer('systemctl', 'restart', '--no-block', 'conversion-dvd.service')


def film_a_effacer(chemin):
    """(ce qu'il faut effacer, dossier du film ou None). Refuse tout ce qui n'est pas un film rangé dans le disque des films."""
    base = FILMS.resolve()
    fichier = Path(chemin)
    try:
        dans = fichier.relative_to(FILMS).parts
        vrai = fichier.resolve(strict=True)
    except (ValueError, OSError):
        raise Refus('Je ne trouve plus ce film sur la tour.') from None
    if not dans or '..' in dans or any(p.startswith('.') for p in dans) or vrai != base.joinpath(*dans):
        raise Refus('Ce fichier n\'est pas un film rangé dans le disque des films. Je n\'ai rien effacé.')
    if not vrai.is_file() or vrai.suffix.lower() not in EXT_VIDEO:
        raise Refus('Ce n\'est pas un fichier de film. Je n\'ai rien effacé.')
    dossier = base / dans[0] if len(dans) > 1 else None
    if dossier:
        autres = [v for v in dossier.rglob('*') if v.suffix.lower() in EXT_VIDEO and v != vrai and 'extras' not in v.relative_to(dossier).parts]
        if not autres:
            return [dossier], dossier
    # Un autre film est rangé au même endroit : seulement ce fichier, et ceux qui portent son nom (sous-titres, image)
    return [vrai, *(v for v in vrai.parent.iterdir() if v.is_file() and v.suffix.lower() not in EXT_VIDEO and v.name.startswith(vrai.stem + '.'))], None


def supprimer(chemin):
    """Rend le nombre d'octets libérés."""
    verifier_disque_films()
    cibles, dossier = film_a_effacer(chemin)
    taille = sum(taille_dossier(c) if c.is_dir() else c.stat().st_size for c in cibles)
    try:
        for c in cibles:
            if c.is_dir():
                shutil.rmtree(c)
            else:
                c.unlink()
    except OSError as e:
        raise Refus(f'La tour n\'a pas réussi à tout effacer. ({e.strerror})') from e
    go = f'{taille / 1e9:.1f}'.replace('.', ',')
    dire(f'🗑️ « {(dossier or cibles[0]).name} » est effacé ({go} Go).')
    return taille


def journal():
    try:
        return (ETAT / 'journal.txt').read_text(encoding='utf-8').splitlines()
    except OSError:
        return []


def etat():
    print('\n'.join(journal()[-8:]) or 'Aucun disque copié pour l\'instant. Mets un DVD dans la tour, la copie part toute seule.')


def main():
    action = sys.argv[1] if len(sys.argv) > 1 else 'etat'
    if action == 'copier':
        try:
            copier()
        except Refus as e:
            dire(str(e))
        except Exception as e:
            dire(f'❌ Erreur imprévue pendant la copie ({e!r}).')
            raise
        finally:
            ejecter()
    elif action == 'auto':
        auto()
    elif action == 'disque':
        print(json.dumps(disque(), ensure_ascii=False))
    elif action in ('ouvrir', 'fermer'):
        try:
            tiroir(action == 'ouvrir')
        except Refus as e:
            sys.exit(str(e))
    elif action == 'convertir':
        try:
            convertir()
        except Refus as e:
            dire(str(e))
    elif action == 'ajouter' and len(sys.argv) > 3:
        try:
            ajouter(sys.argv[2], sys.argv[3])
        except Refus as e:
            dire(str(e))
    elif action == 'garder-longue' and len(sys.argv) > 2:
        demander_version_longue(sys.argv[2])
    elif action == 'supprimer':
        try:
            print(json.dumps({'libere': supprimer(sys.stdin.read().rstrip('\n'))}))
        except Refus as e:
            sys.exit(str(e))
    elif action == 'relancer':
        relancer()
    else:
        etat()


if __name__ == '__main__':
    main()
