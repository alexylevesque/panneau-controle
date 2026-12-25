#!/usr/bin/python3 -I
"""Prend les nouvelles chansons d'une clé USB et les range dans /mnt/musique.

  importer-musique cle /dev/sdX1   lancé par systemd quand on branche une clé
  importer-musique details         ce qui a été fait de chaque chanson
  importer-musique                 affiche où c'est rendu

Rien n'est jamais écrit ni lancé sur la clé : elle est montée en lecture seule, et les chansons sont lues sans être root.
Une chanson est reconnue par son son, pas par son nom : la même en MP3 et en WAV compte pour une seule.
Le WAV et les autres formats sans perte deviennent des FLAC. Le MP3 et les autres formats avec perte restent comme ils sont.
"""

import array
import datetime
import errno
import fcntl
import json
import os
import re
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

MUSIQUE = Path(os.environ.get('MUSIQUE_DOSSIER', '/mnt/musique'))
ETAT = Path(os.environ.get('MUSIQUE_ETAT', '/var/lib/importer-musique'))
MONTAGES = Path(os.environ.get('MUSIQUE_MONTAGES', '/run/importer-musique'))
IMPORT = MUSIQUE / '.import'
REMPLACEES = IMPORT / 'remplacees'
DETAILS = IMPORT / 'details.txt'

MO = 1024 ** 2
RESERVE = 500 * MO          # on ne remplit jamais le disque jusqu'au bout
DELAI = 15 * 60             # secondes : une chanson qui prend plus que ça est abîmée
EXTENSIONS = {'.mp3', '.flac', '.wav', '.wave', '.waz', '.w64', '.aif', '.aiff', '.aifc', '.m4a', '.aac', '.ogg', '.oga', '.opus',
              '.wma', '.ape', '.wv', '.tta', '.mka'}
# Les seuls formats que ffmpeg a le droit d'ouvrir : une fausse chanson ne peut pas lui faire lire un autre fichier
FORMATS = 'mp3,flac,wav,w64,aiff,mov,aac,ogg,asf,ape,wv,tta,matroska'
SANS_PERTE = re.compile(r'pcm_[suf]\d|flac$|alac$|ape$|wavpack$|tta$')
SYSTEMES = {'vfat': [('vfat', 'utf8=1')], 'exfat': [('exfat', '')], 'ntfs': [('ntfs3', 'iocharset=utf8'), ('ntfs', '')],
            'ext4': [('ext4', 'noload')], 'ext3': [('ext4', 'noload')], 'ext2': [('ext4', '')], 'hfsplus': [('hfsplus', '')]}

SON = '0:a:0'               # pour ffmpeg : la première piste de son du fichier

# L'empreinte du son (Chromaprint) : un nombre de 32 bits à peu près aux 0,124 seconde
ECART = 24                  # environ 3 secondes de silence en plus ou en moins au début ou à la fin
EMPREINTE_MIN = 80          # environ 10 secondes : plus court, on ne se fie pas à l'empreinte
VARIETE_MIN = 40            # nombres différents : un son trop simple ressemble à n'importe quoi
BITS_DIFFERENTS = 0.15      # sur toute la chanson
BITS_DIFFERENTS_10S = 0.35  # sur n'importe quel bout de 10 secondes : une autre version (remix, censurée) est gardée


class Refus(Exception):
    """Un problème à expliquer simplement à la personne."""


class CleRetiree(Exception):
    pass


def propre(texte):
    """Un nom qui vient de la clé, sans rien qui puisse brouiller le journal ou le terminal."""
    texte = str(texte).encode('utf-8', 'replace').decode('utf-8')
    return ''.join(c if c.isprintable() else ' ' for c in texte)


def horodater(fichier, message):
    heure = datetime.datetime.now().strftime('%Y-%m-%d %H:%M')
    with open(fichier, 'a', encoding='utf-8') as f:
        f.write(f'{heure}  {propre(message)}\n')


def dire(message):
    print(propre(message), flush=True)
    ETAT.mkdir(parents=True, exist_ok=True)
    horodater(ETAT / 'journal.txt', message)


def pluriel(n, un, plusieurs):
    return f'{n} {un if n < 2 else plusieurs}'


# ───────── La clé (en root) ─────────

def vrai_appareil(demande):
    """Le disque demandé, seulement s'il est dans la liste de ceux que le noyau connaît."""
    for nom in os.listdir('/sys/class/block'):
        if demande == f'/dev/{nom}':
            return f'/dev/{nom}'
    raise Refus('❌ La clé a été retirée avant que je puisse la lire.')


def infos_cle(appareil):
    """Ce que dit la clé elle-même : son format, son numéro et son nom."""
    r = subprocess.run(['blkid', '-p', '-o', 'export', appareil], capture_output=True, text=True, errors='replace')
    if not os.path.exists(appareil):
        raise Refus('❌ La clé a été retirée avant que je puisse la lire.')
    infos = {}
    for ligne in r.stdout.splitlines():
        cle, _, valeur = ligne.partition('=')
        infos[cle] = valeur
    return infos


def deja_montee(appareil):
    r = subprocess.run(['findmnt', '-n', '-o', 'TARGET', '--source', appareil], capture_output=True, text=True, errors='replace')
    return r.stdout.splitlines()


def monter(appareil, systeme, dossier):
    if systeme not in SYSTEMES:
        raise Refus(f'❌ Je ne sais pas lire cette clé (format « {systeme or "inconnu"} »). Mets tes chansons sur une clé en ExFAT ou en FAT32. Ne formate pas celle-ci avant d\'avoir copié ce qu\'il y a dessus.')
    dossier.mkdir(parents=True, exist_ok=True)
    for sorte, option in SYSTEMES[systeme]:
        options = ','.join(filter(None, ['ro,nosuid,nodev,noexec', option]))
        r = subprocess.run(['mount', '-t', sorte, '-o', options, appareil, str(dossier)], capture_output=True, text=True)
        if r.returncode == 0:
            return
    raise Refus(f'❌ La clé ne s\'ouvre pas : {r.stderr.strip()}')


def lire_cle(demande):
    appareil = vrai_appareil(demande)
    montee = deja_montee(appareil)
    if montee:
        if montee[0].startswith(('/media/', '/run/media/')):
            raise Refus('❌ La clé est déjà ouverte par une autre application. Ferme-la, puis retire la clé et remets-la.')
        print(f'{appareil} sert déjà à autre chose, je n\'y touche pas.')
        return
    infos = infos_cle(appareil)
    if not os.path.ismount(MUSIQUE):
        raise Refus(f'❌ Clé branchée, mais l\'espace musique ({MUSIQUE}) n\'est pas encore prêt. Je n\'ai rien copié.')
    proprio = MUSIQUE.stat()
    if proprio.st_uid == 0:
        raise Refus(f'❌ L\'espace musique ({MUSIQUE}) doit appartenir à ton utilisateur, pas à root. Je n\'ai rien copié.')
    dossier = MONTAGES / Path(appareil).name
    monter(appareil, infos.get('TYPE'), dossier)
    try:
        nom = infos.get('LABEL') or 'sans nom'
        dire(f'🎵 Clé « {nom} » branchée, je regarde les chansons…')
        # La lecture des chansons se fait avec l'utilisateur à qui appartient la musique, jamais en root
        with subprocess.Popen([sys.executable, '-I', os.path.abspath(__file__), 'lire', str(dossier), infos.get('UUID') or nom, appareil],
                              stdout=subprocess.PIPE, text=True, encoding='utf-8', errors='replace', cwd='/',
                              user=proprio.st_uid, group=proprio.st_gid, extra_groups=[]) as enfant:
            for ligne in enfant.stdout:
                dire(ligne.rstrip('\n'))
        if enfant.returncode:
            raise Refus('❌ Erreur imprévue. Envoie-moi ce que ça affiche :  journalctl -u "importer-musique@*" -n 40')
    finally:
        subprocess.run(['umount', '-l', str(dossier)], check=False)


# ───────── Une chanson ─────────

def ffmpeg(programme, *args):
    try:
        return subprocess.run([programme, '-v', 'error', *map(str, args)], stdin=subprocess.DEVNULL, capture_output=True, timeout=DELAI)
    except subprocess.TimeoutExpired:
        return None


def entree(fichier):
    return ['-protocol_whitelist', 'file', '-format_whitelist', FORMATS, '-i', f'file:{fichier}']


def analyser(fichier):
    """Ce qu'on sait d'une chanson, ou None si elle ne se lit pas."""
    r = ffmpeg('ffprobe', '-of', 'json', '-show_format', '-show_streams', *entree(fichier))
    if r is None or r.returncode:
        return None
    infos = json.loads(r.stdout)
    son = next((s for s in infos.get('streams', []) if s.get('codec_type') == 'audio'), None)
    if not son:
        return None
    with tempfile.TemporaryDirectory(dir=IMPORT) as temp:
        # Une seule lecture donne les deux : la somme de contrôle du son exact, et son empreinte
        r = ffmpeg('ffmpeg', *entree(fichier), '-map', SON, '-c:a', 'pcm_s24le', '-f', 'md5', f'{temp}/md5',
                   '-map', SON, '-ac', '2', '-f', 'chromaprint', '-fp_format', 'raw', f'{temp}/empreinte')
        if r is None or r.returncode:
            return None
        md5 = Path(temp, 'md5').read_text().strip()
        empreinte = Path(temp, 'empreinte').read_bytes()
    if md5.endswith('d41d8cd98f00b204e9800998ecf8427e'):    # aucun son
        return None
    tags = {}
    for source in (son.get('tags'), infos['format'].get('tags')):
        tags.update({k.lower(): propre(v).strip() for k, v in (source or {}).items()})
    sans_perte = bool(SANS_PERTE.match(son.get('codec_name', '')))
    abimee = sans_perte and bool(r.stderr.strip())          # les MP3 ont souvent de petites erreurs sans importance
    return {
        'md5': md5, 'empreinte': empreinte, 'tags': tags, 'abimee': abimee,
        'sans_perte': sans_perte and not abimee,
        'debit': 0 if abimee else int(son.get('bit_rate') or infos['format'].get('bit_rate') or 0),
        'a_convertir': sans_perte and not abimee and infos['format']['format_name'] != 'flac',
        'bits16': son.get('sample_fmt') in ('u8', 'u8p', 's16', 's16p'),
        'pochette': next((s['index'] for s in infos['streams'] if s.get('disposition', {}).get('attached_pic')), None),
    }


def fiable(empreinte):
    nombres = array.array('I', empreinte)
    return len(nombres) >= EMPREINTE_MIN and len(set(nombres)) >= VARIETE_MIN


def bits_differents(a, b, debut, fin):
    return (int.from_bytes(a[debut * 4:fin * 4], 'little') ^ int.from_bytes(b[debut * 4:fin * 4], 'little')).bit_count() / (32 * (fin - debut))


def meme_son(a, b):
    """Vrai si deux empreintes viennent du même enregistrement, même si le format ou la qualité change."""
    if abs(len(a) - len(b)) > ECART * 4:
        return False
    meilleur = (1, a, b, 0)
    for decalage in range(-ECART, ECART + 1):
        x, y = a[max(decalage, 0) * 4:], b[max(-decalage, 0) * 4:]
        n = min(len(x), len(y)) // 4
        if n >= EMPREINTE_MIN // 2:
            meilleur = min(meilleur, (bits_differents(x, y, 0, n), x, y, n), key=lambda m: m[0])
    score, x, y, n = meilleur
    if score > BITS_DIFFERENTS:
        return False
    bout = EMPREINTE_MIN
    return all(bits_differents(x, y, i, min(i + bout, n)) <= BITS_DIFFERENTS_10S for i in range(0, max(n - bout // 2, 1), bout // 2))


def meilleure(nouvelle, ancienne):
    """Vrai si la nouvelle version vaut la peine de remplacer l'ancienne."""
    if nouvelle['sans_perte'] != bool(ancienne['sans_perte']):
        return nouvelle['sans_perte']
    return not nouvelle['sans_perte'] and nouvelle['debit'] > 1.25 * ancienne['debit']


def en_flac(source, sortie, infos, tags):
    """Convertit en FLAC, puis vérifie que le son est resté exactement le même."""
    image = [] if infos['pochette'] is None else ['-map', f'0:{infos["pochette"]}', '-c:v', 'copy', '-disposition:v', 'attached_pic']
    noms = [x for k, v in tags.items() for x in ('-metadata', f'{k}={v}')]
    r = ffmpeg('ffmpeg', '-y', *entree(source), '-map', SON, *image, '-c:a', 'flac', '-compression_level', '8',
               '-sample_fmt', 's16' if infos['bits16'] else 's32', *noms, '-f', 'flac', f'file:{sortie}')
    if r is None or r.returncode:
        return None
    resultat = analyser(sortie)
    return resultat if resultat and resultat['md5'] == infos['md5'] else None


# ───────── Où la ranger ─────────

def nom_de_fichier(texte):
    texte = re.sub(r'[/\\:*?"<>|]', '-', propre(texte)).strip(' .')
    return texte.encode('utf-8')[:120].decode('utf-8', 'ignore').strip(' .')


def deviner(nom):
    """« 03 - Artiste - Titre » donne l'artiste et le titre. Sinon, on ne sait pas."""
    nom = ' '.join(nom.replace('_', ' ').split())
    nom = re.sub(r'^\d{1,3} ?[-._)] ?', '', nom)
    morceaux = re.split(' [-–—] ', nom, maxsplit=1)
    return {'artist': morceaux[0], 'title': morceaux[1]} if len(morceaux) == 2 and all(morceaux) else {}


def ou_ranger(tags, nom, extension):
    artiste = nom_de_fichier(tags.get('album_artist') or tags.get('artist') or '')
    titre = nom_de_fichier(tags.get('title') or '')
    if not artiste or not titre:
        return Path('À trier', (nom_de_fichier(nom) or 'chanson') + extension)
    piste = re.match(r'\d+', tags.get('track', ''))
    album = nom_de_fichier(tags.get('album') or '')
    if piste and album:
        titre = f'{int(piste.group()):02d} {titre}'
    return Path(artiste, album, titre + extension)


def place_libre(chemin):
    """Le même chemin, ou avec « (2) » si une autre chanson porte déjà ce nom."""
    essai, n = chemin, 2
    while (MUSIQUE / essai).exists():
        essai, n = chemin.with_name(f'{chemin.stem} ({n}){chemin.suffix}'), n + 1
    return essai


# ───────── La liste des chansons déjà là ─────────

class Liste:
    def __init__(self):
        self.base = sqlite3.connect(IMPORT / 'chansons.db')
        self.base.row_factory = sqlite3.Row
        self.base.executescript('''
            CREATE TABLE IF NOT EXISTS chansons (id INTEGER PRIMARY KEY AUTOINCREMENT, chemin BLOB UNIQUE, taille INTEGER, date INTEGER,
                md5 TEXT, empreinte BLOB, sans_perte INTEGER, debit INTEGER);
            CREATE INDEX IF NOT EXISTS par_md5 ON chansons (md5);
            CREATE TABLE IF NOT EXISTS vues (cle TEXT, chemin BLOB, taille INTEGER, date INTEGER, chanson INTEGER,
                PRIMARY KEY (cle, chemin));''')

    def noter(self, chemin, infos, numero=None):
        s = (MUSIQUE / chemin).stat()
        valeurs = (os.fsencode(chemin), s.st_size, s.st_mtime_ns, infos['md5'], infos['empreinte'], infos['sans_perte'], infos['debit'])
        with self.base:
            if numero:
                self.base.execute('UPDATE chansons SET chemin=?, taille=?, date=?, md5=?, empreinte=?, sans_perte=?, debit=? WHERE id=?',
                                  (*valeurs, numero))
                return numero
            return self.base.execute('INSERT INTO chansons (chemin, taille, date, md5, empreinte, sans_perte, debit) VALUES (?,?,?,?,?,?,?)',
                                     valeurs).lastrowid

    def mettre_a_jour(self):
        """Suit ce que la personne a ajouté, déplacé ou effacé elle-même dans le dossier de musique."""
        connues = {r['chemin']: r for r in self.base.execute('SELECT id, chemin, taille, date, md5 FROM chansons')}
        presentes = {os.fsencode(os.path.relpath(f, MUSIQUE)): s for f, s in chansons_du_dossier(MUSIQUE)}
        disparues = {r['md5']: r['id'] for c, r in connues.items() if c not in presentes}
        for chemin, s in presentes.items():
            connue = connues.get(chemin)
            if connue and (connue['taille'], connue['date']) == (s.st_size, s.st_mtime_ns):
                continue
            infos = analyser(MUSIQUE / os.fsdecode(chemin))
            if infos:
                self.noter(os.fsdecode(chemin), infos, connue['id'] if connue else disparues.pop(infos['md5'], None))
        with self.base:
            self.base.executemany('DELETE FROM chansons WHERE id=?', [(i,) for i in disparues.values()])
            self.base.execute('DELETE FROM vues WHERE chanson NOT IN (SELECT id FROM chansons)')

    def trouver(self, infos):
        exacte = self.base.execute('SELECT * FROM chansons WHERE md5=?', (infos['md5'],)).fetchone()
        if exacte or not fiable(infos['empreinte']):
            return exacte
        n = len(infos['empreinte'])
        proches = self.base.execute('SELECT * FROM chansons WHERE length(empreinte) BETWEEN ? AND ?', (n - ECART * 4, n + ECART * 4))
        return next((r for r in proches if fiable(r['empreinte']) and meme_son(infos['empreinte'], r['empreinte'])), None)

    def deja_vue(self, cle, chemin, s):
        return self.base.execute('SELECT 1 FROM vues WHERE cle=? AND chemin=? AND taille=? AND date=?',
                                 (cle, chemin, s.st_size, s.st_mtime_ns)).fetchone()

    def noter_vue(self, cle, chemin, s, numero):
        with self.base:
            self.base.execute('INSERT OR REPLACE INTO vues VALUES (?,?,?,?,?)', (cle, chemin, s.st_size, s.st_mtime_ns, numero))


def chansons_du_dossier(racine):
    """Les vrais fichiers de musique, sans suivre les liens, et sans les dossiers cachés ni les « ._ » du Mac."""
    for dossier, sous_dossiers, fichiers in os.walk(racine):
        sous_dossiers[:] = sorted(d for d in sous_dossiers if not d.startswith(('.', '$')) and d != 'System Volume Information')
        for nom in sorted(fichiers):
            if nom.startswith('.') or os.path.splitext(nom)[1].lower() not in EXTENSIONS:
                continue
            chemin = os.path.join(dossier, nom)
            try:
                s = os.lstat(chemin)
            except OSError:
                continue
            if stat.S_ISREG(s.st_mode):
                yield chemin, s


# ───────── L'importation (jamais en root) ─────────

def convertir(temp, infos, tags, extension):
    """Le fichier à ranger, ce qu'on en sait et son extension. Si la conversion n'est pas parfaite, l'original est gardé."""
    if infos['a_convertir']:
        sortie = temp.with_name('converti.flac')
        convertie = en_flac(temp, sortie, infos, {k: tags[k] for k in ('artist', 'title') if k in tags})
        if convertie:
            return sortie, convertie, '.flac'
    return temp, infos, extension


def mettre_de_cote(ancienne, chemin):
    """Range l'ancienne version à part, sans l'effacer. Sans nom d'artiste, la nouvelle prend sa place exacte."""
    vieux = Path(os.fsdecode(ancienne['chemin']))
    a_cote = REMPLACEES / f'{ancienne["id"]}-{datetime.datetime.now():%Y%m%d%H%M%S} {vieux.name}'
    os.replace(MUSIQUE / vieux, a_cote)
    return vieux.with_suffix(chemin.suffix) if chemin.parts[0] == 'À trier' else chemin


def importer_une(liste, nom, temp):
    """Range une chanson déjà copiée dans « temp ». Donne (ce qui s'est passé, son numéro, son chemin)."""
    infos = analyser(temp)
    if not infos:
        return 'illisible', None, None
    ancienne = liste.trouver(infos)
    if ancienne and not meilleure(infos, ancienne):
        return 'deja', ancienne['id'], os.fsdecode(ancienne['chemin'])

    base, extension = os.path.splitext(nom)
    extension = '.wav' if extension.lower() == '.waz' else extension.lower()
    tags = infos['tags']
    if not (tags.get('artist') and tags.get('title')):
        tags = {**tags, **deviner(base)}
    pret, infos, extension = convertir(temp, infos, tags, extension)
    chemin = ou_ranger(tags, base, extension)
    quoi = 'abimee' if infos['abimee'] else 'nouvelle'
    if ancienne:
        quoi = 'meilleure'
        chemin = mettre_de_cote(ancienne, chemin)
    chemin = place_libre(chemin)
    (MUSIQUE / chemin).parent.mkdir(parents=True, exist_ok=True)
    os.replace(pret, MUSIQUE / chemin)
    return quoi, liste.noter(str(chemin), infos, ancienne['id'] if ancienne else None), str(chemin)


MOTS = {'nouvelle': '✔ nouvelle', 'meilleure': '⬆ meilleure qualité', 'abimee': '⚠ gardée, mais un peu abîmée', 'deja': '＝ déjà là',
        'illisible': '❌ illisible'}


def copier(source, dest, appareil):
    """Copie depuis la clé. Une erreur de lecture veut dire que la clé est partie, ou que ce fichier est abîmé."""
    try:
        with open(os.open(source, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as f, open(dest, 'wb') as g:
            shutil.copyfileobj(f, g, MO)
        return True
    except OSError as e:
        if e.errno == errno.ENOSPC:
            raise
        if appareil and not os.path.exists(appareil):
            raise CleRetiree from e
        return False


def prendre(liste, source, relatif, appareil):
    """Copie une chanson de la clé, la range, et note ce qui a été fait."""
    with tempfile.TemporaryDirectory(dir=IMPORT) as dossier:
        temp = Path(dossier, 'copie')
        lue = copier(source, temp, appareil)
        quoi, numero, chemin = importer_une(liste, os.path.basename(source), temp) if lue else ('illisible', None, None)
    horodater(DETAILS, f'{MOTS[quoi]} : {relatif}' + (f'  →  {chemin}' if chemin else ''))
    return quoi, numero


def prendre_toutes(liste, racine, cle, appareil, a_lire, compte):
    """Vrai si la clé est restée branchée jusqu'au bout."""
    for i, (source, s) in enumerate(a_lire, 1):
        if shutil.disk_usage(MUSIQUE).free < 2 * s.st_size + RESERVE:   # la copie et sa version FLAC, le temps de vérifier
            compte['place'] += 1
            continue
        relatif = os.path.relpath(source, racine)
        try:
            quoi, numero = prendre(liste, source, relatif, appareil)
        except CleRetiree:
            return False
        compte[quoi] += 1
        if numero:
            liste.noter_vue(cle, os.fsencode(relatif), s, numero)
        if i % 50 == 0:
            print(f'⏳ {i} chansons regardées sur {len(a_lire)}…', flush=True)
    return True


def importer(racine, cle, appareil=None):
    if not os.path.ismount(MUSIQUE):
        raise Refus(f'❌ L\'espace musique ({MUSIQUE}) n\'est pas branché. Je n\'ai rien copié.')
    REMPLACEES.mkdir(parents=True, exist_ok=True)
    (IMPORT / '.ignore').touch()    # Jellyfin saute ce dossier
    with open(IMPORT / 'verrou', 'w') as verrou:
        fcntl.flock(verrou, fcntl.LOCK_EX)      # deux clés en même temps : l'une après l'autre
        for reste in IMPORT.glob('tmp*'):       # une importation coupée par une panne
            shutil.rmtree(reste, ignore_errors=True)
        liste = Liste()
        liste.mettre_a_jour()
        chansons = list(chansons_du_dossier(racine))
        if not chansons:
            print('Aucune chanson sur cette clé.', flush=True)
            return
        a_lire = [(source, s) for source, s in chansons
                  if not liste.deja_vue(cle, os.fsencode(os.path.relpath(source, racine)), s)]
        compte = dict.fromkeys([*MOTS, 'place'], 0)
        compte['deja'] = len(chansons) - len(a_lire)
        if a_lire:
            print(f'⏳ {pluriel(len(a_lire), "chanson", "chansons")} à regarder. Laisse la clé branchée.', flush=True)
        complete = prendre_toutes(liste, racine, cle, appareil, a_lire, compte)
        os.sync()
        print(bilan(compte, not complete), flush=True)


def bilan(compte, retiree):
    phrases = [pluriel(compte['nouvelle'] + compte['abimee'], 'nouvelle chanson sauvegardée', 'nouvelles chansons sauvegardées'),
               f'{compte["deja"]} déjà là']
    if compte['meilleure']:
        phrases.append(f'{compte["meilleure"]} en meilleure qualité qu\'avant')
    if compte['abimee']:
        phrases.append(f'{compte["abimee"]} un peu abîmées, gardées quand même')
    if compte['illisible']:
        phrases.append(f'{compte["illisible"]} illisibles')
    reste = f'{shutil.disk_usage(MUSIQUE).free / 1024 ** 3:.1f}'.replace('.', ',')
    texte = ', '.join(phrases) + f'. Il reste {reste} Go.'
    if compte['place']:
        texte += f' ⚠ Plus assez de place pour {pluriel(compte["place"], "chanson", "chansons")}.'
    if retiree:
        return f'⚠ Clé retirée avant la fin : {texte} Remets-la et je continue où j\'étais rendu.'
    return f'✔ Fini, tu peux retirer la clé : {texte}'


def montrer(fichier, lignes, rien):
    try:
        print('\n'.join(fichier.read_text(encoding='utf-8').splitlines()[-lignes:]))
    except OSError:
        print(rien)


def main():
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))   # range les fichiers temporaires et démonte la clé
    action = sys.argv[1] if len(sys.argv) > 1 else 'etat'
    if action == 'cle' and len(sys.argv) == 3:
        try:
            lire_cle(sys.argv[2])
        except Refus as e:
            dire(str(e))
    elif action == 'lire' and len(sys.argv) in (4, 5):
        try:
            importer(*sys.argv[2:])
        except Refus as e:
            print(e, flush=True)
    elif action == 'details':
        montrer(DETAILS, 200, 'Aucune chanson regardée pour l\'instant.')
    else:
        montrer(ETAT / 'journal.txt', 8, 'Aucune clé lue pour l\'instant. Branche ta clé dans la tour, ça part tout seul.')


if __name__ == '__main__':
    main()
