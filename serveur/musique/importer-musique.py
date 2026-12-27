#!/usr/bin/python3 -I
"""Prend les nouvelles chansons d'une clé USB et les range dans /mnt/musique.

  importer-musique cle /dev/sdX1   lancé par systemd quand on branche une clé : copie les chansons, puis la clé peut partir
  importer-musique tri             lancé par systemd quand des chansons copiées attendent d'être triées
  importer-musique noms            lancé par systemd après le tri : cherche le nom des chansons sans nom, sur Internet
  importer-musique connecter       demande les clés d'AcoustID, pour chercher ces noms
  importer-musique details         ce qui a été fait de chaque chanson
  importer-musique                 affiche où c'est rendu

Rien n'est jamais écrit ni lancé sur la clé : elle est montée en lecture seule, et les chansons sont lues sans être root.
Une chanson est reconnue par son son, pas par son nom : la même en MP3 et en WAV compte pour une seule.
Le WAV et les autres formats sans perte deviennent des FLAC. Le MP3 et les autres formats avec perte restent comme ils sont.
"""

import array
import concurrent.futures
import datetime
import difflib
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
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

MUSIQUE = Path(os.environ.get('MUSIQUE_DOSSIER', '/mnt/musique'))
ETAT = Path(os.environ.get('MUSIQUE_ETAT', '/var/lib/importer-musique'))
MONTAGES = Path(os.environ.get('MUSIQUE_MONTAGES', '/run/importer-musique'))
IMPORT = MUSIQUE / '.import'
REMPLACEES = IMPORT / 'remplacees'
DETAILS = IMPORT / 'details.txt'
ATTENTE = IMPORT / 'attente'       # copiées de la clé, pas encore triées
LIMITE = IMPORT / 'limite-go'          # écrit par agrandir-musique.sh
CLES_ACOUSTID = IMPORT / 'acoustid.json'

MO = 1024 ** 2
RESERVE = 500 * MO          # on ne remplit jamais le disque jusqu'au bout,
PART_RESERVE = 0.05         # et sur un gros disque, on laisse 5 % aux films
DELAI = 15 * 60             # secondes : une chanson qui prend plus que ça est abîmée
EXTENSIONS = {'.mp3', '.flac', '.wav', '.wave', '.waz', '.w64', '.aif', '.aiff', '.aifc', '.m4a', '.aac', '.ogg', '.oga', '.opus',
              '.wma', '.ape', '.wv', '.tta', '.mka'}
# Les seuls formats que ffmpeg a le droit d'ouvrir : une fausse chanson ne peut pas lui faire lire un autre fichier
FORMATS = 'mp3,flac,wav,w64,aiff,mov,aac,ogg,asf,ape,wv,tta,matroska'
SANS_PERTE = re.compile(r'pcm_[suf]\d|flac$|alac$|ape$|wavpack$|tta$')
SYSTEMES = {'vfat': [('vfat', 'utf8=1')], 'exfat': [('exfat', '')], 'ntfs': [('ntfs3', 'iocharset=utf8'), ('ntfs', '')],
            'ext4': [('ext4', 'noload')], 'ext3': [('ext4', 'noload')], 'ext2': [('ext4', '')], 'hfsplus': [('hfsplus', '')]}

A_TRIER = 'À trier'
SON = '0:a:0'               # pour ffmpeg : la première piste de son du fichier

# L'empreinte du son (Chromaprint) : un nombre de 32 bits à peu près aux 0,124 seconde
ECART = 24                  # environ 3 secondes de silence en plus ou en moins au début ou à la fin
EMPREINTE_MIN = 80          # environ 10 secondes : plus court, on ne se fie pas à l'empreinte
VARIETE_MIN = 40            # nombres différents : un son trop simple ressemble à n'importe quoi
BITS_DIFFERENTS = 0.15      # sur toute la chanson
BITS_DIFFERENTS_10S = 0.35  # sur n'importe quel bout de 10 secondes : une autre version (remix, censurée) est gardée


class Refus(Exception):
    """Un problème à expliquer simplement à la personne."""


# Les noms qui ne veulent rien dire, mis par les logiciels quand ils ne connaissent pas la chanson
FAUX_NOM = re.compile(r'(unknown|inconnue?|(unknown|no) (artist|title|album)|(artiste|titre|album) inconnue?|untitled|sans titre|n/a|'
                      r'(audio ?)?(track|piste|titre|title) ?\d*)', re.IGNORECASE)
SITE_WEB = re.compile(r'www\.|https?:|\.(com|net|org|ru|info)\b', re.IGNORECASE)
ACOUSTID = 'https://api.acoustid.org/v2/lookup'
SCORE_MIN = 0.9             # en dessous, AcoustID n'est pas assez sûr
ACCORD_MIN = 0.6            # la part des sources qui doivent donner le même artiste et le même titre
PAUSE = 0.4                 # secondes entre deux demandes : AcoustID en permet 3 par seconde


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


def proprietaire():
    if not os.path.ismount(MUSIQUE):
        raise Refus(f'❌ L\'espace musique ({MUSIQUE}) n\'est pas prêt. Je n\'ai rien copié.')
    proprio = MUSIQUE.stat()
    if proprio.st_uid == 0:
        raise Refus(f'❌ L\'espace musique ({MUSIQUE}) doit appartenir à ton utilisateur, pas à root. Je n\'ai rien copié.')
    return proprio


def sans_root(*args):
    """Fait le travail avec l'utilisateur à qui appartient la musique, jamais en root, et garde ce qu'il dit dans le journal."""
    proprio = proprietaire()
    with subprocess.Popen([sys.executable, '-I', os.path.abspath(__file__), 'travail', *args],
                          stdout=subprocess.PIPE, text=True, encoding='utf-8', errors='replace', cwd='/',
                          user=proprio.st_uid, group=proprio.st_gid, extra_groups=[]) as enfant:
        for ligne in enfant.stdout:
            dire(ligne.rstrip('\n'))
    if enfant.returncode:
        raise Refus('❌ Erreur imprévue. Envoie-moi ce que ça affiche :  journalctl -u "importer-musique*" -n 40')


def lire_cle(demande):
    appareil = vrai_appareil(demande)
    montee = deja_montee(appareil)
    if montee:
        if montee[0].startswith(('/media/', '/run/media/')):
            raise Refus('❌ La clé est déjà ouverte par une autre application. Ferme-la, puis retire la clé et remets-la.')
        print(f'{appareil} sert déjà à autre chose, je n\'y touche pas.')
        return
    infos = infos_cle(appareil)
    proprietaire()
    dossier = MONTAGES / Path(appareil).name
    monter(appareil, infos.get('TYPE'), dossier)
    try:
        nom = infos.get('LABEL') or 'sans nom'
        dire(f'🎵 Clé « {nom} » branchée, je regarde les chansons…')
        sans_root('copier', str(dossier), infos.get('UUID') or nom, appareil)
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
    with tempfile.TemporaryDirectory(dir=IMPORT, prefix='tri-') as temp:
        # Une seule lecture donne tout : la somme de contrôle du son exact, son empreinte, et celle du début pour AcoustID
        r = ffmpeg('ffmpeg', *entree(fichier), '-map', SON, '-c:a', 'pcm_s24le', '-f', 'md5', f'{temp}/md5',
                   '-map', SON, '-ac', '2', '-f', 'chromaprint', '-fp_format', 'raw', f'{temp}/empreinte',
                   '-map', SON, '-ac', '2', '-t', '120', '-f', 'chromaprint', '-fp_format', 'base64', f'{temp}/acoustid')
        if r is None or r.returncode:
            return None
        md5 = Path(temp, 'md5').read_text().strip()
        empreinte = Path(temp, 'empreinte').read_bytes()
        acoustid = Path(temp, 'acoustid').read_text().strip()
    if md5.endswith('d41d8cd98f00b204e9800998ecf8427e'):    # aucun son
        return None
    tags = {}
    for source in (son.get('tags'), infos['format'].get('tags')):
        tags.update({k.lower(): propre(v).strip() for k, v in (source or {}).items()})
    sans_perte = bool(SANS_PERTE.match(son.get('codec_name', '')))
    abimee = sans_perte and bool(r.stderr.strip())          # les MP3 ont souvent de petites erreurs sans importance
    return {
        'md5': md5, 'empreinte': empreinte, 'acoustid': acoustid, 'tags': vrais_tags(tags), 'abimee': abimee,
        'sans_perte': sans_perte and not abimee,
        'debit': 0 if abimee else int(son.get('bit_rate') or infos['format'].get('bit_rate') or 0),
        'a_convertir': sans_perte and not abimee and infos['format']['format_name'] != 'flac',
        'bits16': son.get('sample_fmt') in ('u8', 'u8p', 's16', 's16p'),
        'pochette': next((s['index'] for s in infos['streams'] if s.get('disposition', {}).get('attached_pic')), None),
    }


def vrais_tags(tags):
    """Les tags, sans les faux noms comme « Unknown Artist », « Piste 3 » ou l'adresse d'un site."""
    return {k: v for k, v in tags.items()
            if k not in ('artist', 'album_artist', 'title', 'album') or (v and not FAUX_NOM.fullmatch(v) and not SITE_WEB.search(v))}


def est_nommee(tags):
    return bool(tags.get('artist') and tags.get('title'))


def fiable(empreinte):
    nombres = array.array('I', empreinte)
    return len(nombres) >= EMPREINTE_MIN and len(set(nombres)) >= VARIETE_MIN


def bits_differents(a, b, debut, fin):
    return (int.from_bytes(a[debut * 4:fin * 4], 'little') ^ int.from_bytes(b[debut * 4:fin * 4], 'little')).bit_count() / (32 * (fin - debut))


def decalages_possibles(a, b):
    """Compare 10 secondes au milieu, à chaque décalage. Presque toutes les chansons différentes s'arrêtent ici."""
    milieu = min(len(a), len(b)) // 8 - EMPREINTE_MIN // 2
    if milieu < ECART:
        return range(-ECART, ECART + 1)
    x = int.from_bytes(a[milieu * 4:(milieu + EMPREINTE_MIN) * 4], 'little')
    limite = 0.4 * 32 * EMPREINTE_MIN
    return [d for d in range(-ECART, ECART + 1)
            if (x ^ int.from_bytes(b[(milieu - d) * 4:(milieu - d + EMPREINTE_MIN) * 4], 'little')).bit_count() < limite]


def meme_son(a, b):
    """Vrai si deux empreintes viennent du même enregistrement, même si le format ou la qualité change."""
    if abs(len(a) - len(b)) > ECART * 4:
        return False
    meilleur = (1, a, b, 0)
    for decalage in decalages_possibles(a, b):
        x, y = a[max(decalage, 0) * 4:], b[max(-decalage, 0) * 4:]
        n = min(len(x), len(y)) // 4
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
    texte = re.sub(r'[/\\:*?"<>|]', '-', unicodedata.normalize('NFC', propre(texte))).strip(' .')
    return texte.encode('utf-8')[:120].decode('utf-8', 'ignore').strip(' .')


def deviner(nom):
    """« 03 - Artiste - Titre » donne l'artiste et le titre. Sinon, on ne sait pas."""
    nom = ' '.join(nom.replace('_', ' ').split())
    nom = re.sub(r'^\d{1,3} ?[-._)] ?', '', nom)
    morceaux = re.split(' [-–—] ', nom, maxsplit=1)
    devine = vrais_tags(dict(zip(('artist', 'title'), morceaux)))
    return devine if len(devine) == 2 else {}


def simple(texte):
    """Pour comparer deux noms sans tenir compte des majuscules, des accents et de la ponctuation."""
    lettres = unicodedata.normalize('NFKD', texte.casefold())
    return ' '.join(re.sub(r'[^\w]|_', ' ', ''.join(c for c in lettres if not unicodedata.combining(c))).split())


def dossier_existant(parent, nom):
    """« the beatles » va dans le dossier « The Beatles » s'il existe déjà."""
    try:
        presents = os.listdir(MUSIQUE / parent)
    except OSError:
        return parent / nom
    if nom in presents or not simple(nom):
        return parent / nom
    return parent / next((p for p in presents if simple(p) == simple(nom) and (MUSIQUE / parent / p).is_dir()), nom)


def ou_ranger(tags, nom, extension):
    artiste = nom_de_fichier(tags.get('album_artist') or tags.get('artist') or '')
    titre = nom_de_fichier(tags.get('title') or '')
    if not artiste or not titre:
        return Path(A_TRIER, (nom_de_fichier(nom) or 'chanson') + extension)
    piste = re.match(r'\d+', tags.get('track', ''))
    album = nom_de_fichier(tags.get('album') or '')
    if piste and album:
        titre = f'{int(piste.group()):02d} {titre}'
    dossier = dossier_existant(Path(), artiste)
    return (dossier_existant(dossier, album) if album else dossier) / (titre + extension)


def place_libre(chemin):
    """Le même chemin, ou avec « (2) » si une autre chanson porte déjà ce nom."""
    essai, n = chemin, 2
    while (MUSIQUE / essai).exists():
        essai, n = chemin.with_name(f'{chemin.stem} ({n}){chemin.suffix}'), n + 1
    return essai


# ───────── La liste des chansons déjà là ─────────

class Liste:
    def __init__(self):
        self.base = sqlite3.connect(IMPORT / 'chansons.db', timeout=120)
        self.base.row_factory = sqlite3.Row
        self.base.executescript("""
            CREATE TABLE IF NOT EXISTS chansons (id INTEGER PRIMARY KEY AUTOINCREMENT, chemin BLOB UNIQUE, taille INTEGER, date INTEGER,
                md5 TEXT, empreinte BLOB, sans_perte INTEGER, debit INTEGER);
            CREATE INDEX IF NOT EXISTS par_md5 ON chansons (md5);
            CREATE INDEX IF NOT EXISTS par_longueur ON chansons (length(empreinte));
            CREATE TABLE IF NOT EXISTS vues (cle TEXT, chemin BLOB, taille INTEGER, date INTEGER, chanson INTEGER,
                PRIMARY KEY (cle, chemin));
            CREATE TABLE IF NOT EXISTS attente (id INTEGER PRIMARY KEY AUTOINCREMENT, cle TEXT, chemin BLOB, taille INTEGER, date INTEGER);""")
        if 'nom' not in {c['name'] for c in self.base.execute('PRAGMA table_info(chansons)')}:
            with self.base:
                # nom : 0 = à chercher, 1 = correct, 2 = cherché, pas trouvé. La taille -1 fait relire les chansons d'avant.
                self.base.execute('ALTER TABLE chansons ADD COLUMN acoustid TEXT')
                self.base.execute('ALTER TABLE chansons ADD COLUMN nom INTEGER DEFAULT 1')
                self.base.execute('UPDATE chansons SET taille = -1')

    def noter(self, chemin, infos, numero=None, nom=None):
        s = (MUSIQUE / chemin).stat()
        nom = int(est_nommee(infos['tags'])) if nom is None else nom
        valeurs = (os.fsencode(chemin), s.st_size, s.st_mtime_ns, infos['md5'], infos['empreinte'], infos['sans_perte'], infos['debit'],
                   infos['acoustid'], nom)
        with self.base:
            if numero:
                self.base.execute('UPDATE chansons SET chemin=?, taille=?, date=?, md5=?, empreinte=?, sans_perte=?, debit=?, acoustid=?, nom=? '
                                  'WHERE id=?', (*valeurs, numero))
                return numero
            return self.base.execute('INSERT INTO chansons (chemin, taille, date, md5, empreinte, sans_perte, debit, acoustid, nom) '
                                     'VALUES (?,?,?,?,?,?,?,?,?)', valeurs).lastrowid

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
            if not infos:
                continue
            deplacee = None if connue else disparues.pop(infos['md5'], None)
            # Si la personne l'a déplacée elle-même, son classement est le bon
            self.noter(os.fsdecode(chemin), infos, connue['id'] if connue else deplacee, 1 if deplacee else None)
        with self.base:
            self.base.executemany('DELETE FROM chansons WHERE id=?', [(i,) for i in disparues.values()])

    def trouver(self, infos):
        exacte = self.base.execute('SELECT * FROM chansons WHERE md5=?', (infos['md5'],)).fetchone()
        if exacte or not fiable(infos['empreinte']):
            return exacte
        n = len(infos['empreinte'])
        proches = self.base.execute('SELECT * FROM chansons WHERE length(empreinte) BETWEEN ? AND ?', (n - ECART * 4, n + ECART * 4))
        return next((r for r in proches if meme_son(infos['empreinte'], r['empreinte']) and fiable(r['empreinte'])), None)

    def deja_vue(self, cle, chemin, s):
        """Vrai si ce fichier de la clé attend d'être trié, est illisible, ou est encore dans la musique."""
        fichier = (cle, chemin, s.st_size, s.st_mtime_ns)
        if self.base.execute('SELECT 1 FROM attente WHERE cle=? AND chemin=? AND taille=? AND date=?', fichier).fetchone():
            return True
        vue = self.base.execute('SELECT v.chanson, c.chemin FROM vues v LEFT JOIN chansons c ON c.id = v.chanson '
                                'WHERE v.cle=? AND v.chemin=? AND v.taille=? AND v.date=?', fichier).fetchone()
        return bool(vue) and (vue['chanson'] == 0 or (vue['chemin'] is not None and (MUSIQUE / os.fsdecode(vue['chemin'])).exists()))

    def noter_vue(self, ligne, numero):
        """Le fichier de la clé est réglé : il devient la chanson « numero », ou 0 s'il est illisible."""
        with self.base:
            self.base.execute('INSERT OR REPLACE INTO vues VALUES (?,?,?,?,?)',
                              (ligne['cle'], ligne['chemin'], ligne['taille'], ligne['date'], numero or 0))
            self.base.execute('DELETE FROM attente WHERE id=?', (ligne['id'],))

    def mettre_en_attente(self, cle, chemin, s, temp):
        with self.base:
            numero = self.base.execute('INSERT INTO attente (cle, chemin, taille, date) VALUES (?,?,?,?)',
                                       (cle, chemin, s.st_size, s.st_mtime_ns)).lastrowid
            os.replace(temp, ATTENTE / str(numero))

    def oublier_perdues(self):
        """Une panne au mauvais moment peut laisser une ligne sans fichier : la chanson sera reprise sur la clé."""
        with self.base:
            for r in self.base.execute('SELECT id FROM attente').fetchall():
                if not (ATTENTE / str(r['id'])).exists():
                    self.base.execute('DELETE FROM attente WHERE id=?', (r['id'],))

    def en_attente(self, combien):
        lignes = {str(r['id']): r for r in self.base.execute('SELECT * FROM attente ORDER BY id')}
        presents = sorted(os.listdir(ATTENTE), key=lambda n: (len(n), n))
        for nom in presents:
            if nom not in lignes:       # jamais noté : la chanson sera reprise sur la clé
                (ATTENTE / nom).unlink()
        return [lignes[n] for n in presents if n in lignes][:combien], len(presents)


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


def verrou(nom):
    """Un seul à la fois : « cle » pour copier une clé, « musique » pour changer le dossier de musique."""
    f = open(IMPORT / f'verrou-{nom}', 'w')
    fcntl.flock(f, fcntl.LOCK_EX)
    return f


def preparer():
    if not os.path.ismount(MUSIQUE):
        raise Refus(f'❌ L\'espace musique ({MUSIQUE}) n\'est pas branché.')
    REMPLACEES.mkdir(parents=True, exist_ok=True)
    ATTENTE.mkdir(exist_ok=True)


def nettoyer(debut):
    """Ce qu'une panne a laissé au milieu du travail."""
    for reste in IMPORT.glob(f'{debut}-*'):
        shutil.rmtree(reste, ignore_errors=True)


def poids_musique():
    """Les octets de tout le dossier de musique, y compris ce qui attend d'être trié."""
    total = 0
    for dossier, _, fichiers in os.walk(MUSIQUE):
        for nom in fichiers:
            try:
                total += os.lstat(os.path.join(dossier, nom)).st_size
            except OSError:
                pass        # déplacé pendant qu'on compte
    return total


class Limite:
    """La part de la musique quand elle partage un disque avec les films. Compter prend du temps : une fois par minute suffit."""
    quand, reste = None, 0

    @classmethod
    def place(cls):
        try:
            maximum = int(LIMITE.read_text()) * 1024 ** 3
        except (OSError, ValueError):
            return sys.maxsize
        if cls.quand is None or time.monotonic() - cls.quand > 60:
            cls.reste, cls.quand = maximum - poids_musique(), time.monotonic()
        return cls.reste


def place():
    """Les octets qu'on peut encore utiliser."""
    disque = shutil.disk_usage(MUSIQUE)
    return min(disque.free - max(RESERVE, disque.total * PART_RESERVE), Limite.place())


class Avancement:
    """Dit où c'est rendu, environ une fois par 5 %."""
    def __init__(self, texte):
        self.texte, self.dernier = texte, 0

    def montrer(self, fait, total):
        pourcent = int(100 * fait / max(total, 1))
        if pourcent >= self.dernier + 5 and pourcent < 100:
            self.dernier = pourcent
            print(f'⏳ {self.texte} : {pourcent} %', flush=True)


# ───────── 1. Copier la clé (jamais en root) ─────────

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


def copier_toutes(liste, racine, cle, appareil, a_copier, compte):
    """Vrai si la clé est restée branchée jusqu'au bout."""
    total, fait = sum(s.st_size for _, s in a_copier), 0
    avancement = Avancement('Copie')
    with tempfile.TemporaryDirectory(dir=IMPORT, prefix='cle-') as dossier:
        temp = Path(dossier, 'copie')
        for source, s in a_copier:
            fait += s.st_size
            if place() < s.st_size:
                compte['place'] += 1
                continue
            try:
                lue = copier(source, temp, appareil)
            except CleRetiree:
                return False
            if lue:
                liste.mettre_en_attente(cle, os.fsencode(os.path.relpath(source, racine)), s, temp)
            compte['copiee' if lue else 'illisible'] += 1
            avancement.montrer(fait, total)
    return True


def copier_cle(racine, cle, appareil=None):
    preparer()
    with verrou('cle'):
        nettoyer('cle')
        liste = Liste()
        liste.oublier_perdues()
        chansons = list(chansons_du_dossier(racine))
        if not chansons:
            print('Aucune chanson sur cette clé. Tu peux la retirer.', flush=True)
            return
        a_copier = [(source, s) for source, s in chansons
                    if not liste.deja_vue(cle, os.fsencode(os.path.relpath(source, racine)), s)]
        if a_copier:
            go = f'{sum(s.st_size for _, s in a_copier) / 1024 ** 3:.1f}'.replace('.', ',')
            print(f'⏳ {pluriel(len(a_copier), "chanson", "chansons")} à copier ({go} Go). Laisse la clé branchée.', flush=True)
        compte = {'copiee': 0, 'illisible': 0, 'place': 0}
        complete = copier_toutes(liste, racine, cle, appareil, a_copier, compte)
        os.sync()
    texte = f'{pluriel(compte["copiee"], "chanson copiée", "chansons copiées")}, {len(chansons) - len(a_copier)} déjà prises avant'
    if compte['illisible']:
        texte += f', {compte["illisible"]} que la clé n\'arrive pas à lire'
    if compte['place']:
        texte += f'. ⚠ Plus assez de place pour {pluriel(compte["place"], "chanson", "chansons")}'
    if not complete:
        print(f'⚠ Clé retirée avant la fin : {texte}. Remets-la et je continue où j\'étais rendu.', flush=True)
        return
    suite = ' Je les trie maintenant, ça continue tout seul.' if compte['copiee'] else ''
    print(f'✔ Copie finie, tu peux retirer la clé : {texte}.{suite}', flush=True)


# ───────── 2. Trier : une seule copie de chaque chanson, au bon endroit ─────────

def convertir(temp, infos, tags, extension, dossier):
    """Le fichier à ranger, ce qu'on en sait et son extension. Si la conversion n'est pas parfaite, l'original est gardé."""
    if infos['a_convertir'] and place() > temp.stat().st_size:
        sortie = Path(dossier, 'converti.flac')
        convertie = en_flac(temp, sortie, infos, {k: tags[k] for k in ('artist', 'title') if k in tags})
        if convertie:
            temp.unlink()
            return sortie, convertie, '.flac'
    return temp, infos, extension


def mettre_de_cote(ancienne, chemin):
    """Range l'ancienne version à part, sans l'effacer. Sans nom d'artiste, la nouvelle prend sa place exacte."""
    vieux = Path(os.fsdecode(ancienne['chemin']))
    a_cote = REMPLACEES / f'{ancienne["id"]}-{datetime.datetime.now():%Y%m%d%H%M%S} {vieux.name}'
    os.replace(MUSIQUE / vieux, a_cote)
    return vieux.with_suffix(chemin.suffix) if chemin.parts[0] == A_TRIER else chemin


def ranger(liste, nom, temp, infos):
    """Range une chanson copiée. Donne (ce qui s'est passé, son numéro, son chemin)."""
    if not infos:
        temp.unlink()
        return 'illisible', None, None
    ancienne = liste.trouver(infos)
    if ancienne and not meilleure(infos, ancienne):
        temp.unlink()
        chemin = os.fsdecode(ancienne['chemin'])
        if ancienne['nom'] != 1 and est_nommee(infos['tags']) and place() > ancienne['taille']:
            nom = {k: infos['tags'][k] for k in ('artist', 'title', 'album') if k in infos['tags']}
            chemin = renommer(liste, ancienne, nom, infos['tags'], 'tri-')      # le doublon, lui, avait le bon nom
        return 'deja', ancienne['id'], chemin

    base, extension = os.path.splitext(nom)
    extension = '.wav' if extension.lower() == '.waz' else extension.lower()
    nommee = est_nommee(infos['tags'])
    tags = infos['tags'] if nommee else {**infos['tags'], **deviner(base)}
    with tempfile.TemporaryDirectory(dir=IMPORT, prefix='tri-') as dossier:
        pret, infos, extension = convertir(temp, infos, tags, extension, dossier)
        chemin = ou_ranger(tags, base, extension)
        quoi = 'abimee' if infos['abimee'] else 'nouvelle'
        if ancienne:
            quoi = 'meilleure'
            nommee = nommee or (chemin.parts[0] == A_TRIER and ancienne['nom'] == 1)
            chemin = mettre_de_cote(ancienne, chemin)
        chemin = place_libre(chemin)
        (MUSIQUE / chemin).parent.mkdir(parents=True, exist_ok=True)
        os.replace(pret, MUSIQUE / chemin)
    return quoi, liste.noter(str(chemin), infos, ancienne['id'] if ancienne else None, int(nommee)), str(chemin)


MOTS = {'nouvelle': '✔ nouvelle', 'meilleure': '⬆ meilleure qualité', 'abimee': '⚠ gardée, mais un peu abîmée', 'deja': '＝ déjà là',
        'illisible': '❌ illisible'}


def trier():
    preparer()
    nettoyer('tri')
    liste = Liste()
    with verrou('musique'):
        liste.mettre_a_jour()
    compte = dict.fromkeys(MOTS, 0)
    avancement = Avancement('Tri')
    ouvriers = max(1, (os.cpu_count() or 2) // 2)
    with concurrent.futures.ThreadPoolExecutor(ouvriers) as equipe:
        while True:
            lignes, reste = liste.en_attente(ouvriers * 8)      # une autre clé peut en ajouter pendant ce temps
            if not lignes:
                break
            fichiers = [ATTENTE / str(ligne['id']) for ligne in lignes]
            for ligne, temp, infos in zip(lignes, fichiers, equipe.map(analyser, fichiers)):
                relatif = os.fsdecode(ligne['chemin'])
                with verrou('musique'):
                    quoi, numero, chemin = ranger(liste, os.path.basename(relatif), temp, infos)
                    liste.noter_vue(ligne, numero)
                compte[quoi] += 1
                horodater(DETAILS, f'{MOTS[quoi]} : {relatif}' + (f'  →  {chemin}' if chemin else ''))
            fait = sum(compte.values())
            avancement.montrer(fait, fait + reste - len(lignes))
    if any(compte.values()):
        print(bilan(compte), flush=True)


def bilan(compte):
    phrases = [pluriel(compte['nouvelle'] + compte['abimee'], 'nouvelle chanson sauvegardée', 'nouvelles chansons sauvegardées'),
               pluriel(compte['deja'], 'doublon sauté', 'doublons sautés')]
    if compte['meilleure']:
        phrases.append(f'{compte["meilleure"]} en meilleure qualité qu\'avant')
    if compte['abimee']:
        phrases.append(f'{compte["abimee"]} un peu abîmées, gardées quand même')
    if compte['illisible']:
        phrases.append(f'{compte["illisible"]} illisibles')
    reste = f'{max(place(), 0) / 1024 ** 3:.1f}'.replace('.', ',')
    return f'✔ Tri fini : {", ".join(phrases)}. Il reste {reste} Go pour la musique.'


# ───────── 3. Retrouver les noms, avec AcoustID ─────────

def demander(cles, chanson):
    """Envoie seulement l'empreinte du son et sa durée, jamais la chanson ni son nom."""
    duree = round(len(chanson['empreinte']) / 4 * 4096 / 3 / 11025 + 2.5)
    corps = urllib.parse.urlencode({'client': cles['application'], 'user': cles['utilisateur'], 'format': 'json', 'duration': duree,
                                    'fingerprint': chanson['acoustid'], 'meta': 'recordings releasegroups sources compress'})
    for essai in range(6):
        time.sleep(PAUSE if essai == 0 else 5 * 2 ** essai)
        try:
            with urllib.request.urlopen(urllib.request.Request(ACOUSTID, corps.encode()), timeout=30) as r:
                reponse = json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 429 or e.code >= 500:
                continue
            try:
                reponse = json.load(e)
            except ValueError:
                reponse = {'error': {'message': f'erreur {e.code}'}}
        except (OSError, ValueError):
            continue
        if reponse.get('status') == 'ok':
            return reponse.get('results') or [], duree
        raise Refus(f'❌ AcoustID refuse de chercher les noms ({(reponse.get("error") or {}).get("message", "sans raison")}). '
                    'Vérifie tes deux clés avec :  importer-musique connecter')
    raise Refus('❌ AcoustID ne répond pas. Je réessaierai la prochaine fois.')


def simple_titre(titre):
    """« Titre (Remastered 2009) » est la même chanson que « Titre », mais pas « Titre (live) »."""
    return simple(re.sub(r'[(\[][^)\]]*(remaster|album version|single version|mono|stereo|explicit)[^)\]]*[)\]]', '', titre, flags=re.IGNORECASE))


def artiste_de(enregistrement):
    return ''.join(a.get('name', '') + a.get('joinphrase', '; ') for a in enregistrement.get('artists') or []).removesuffix('; ').strip()


def seul_album(enregistrements):
    """L'album, seulement s'il n'y a pas de doute : un seul vrai album, sans compter les compilations et les concerts."""
    albums = {}
    for e in enregistrements:
        for g in e.get('releasegroups') or []:
            if g.get('type') == 'Album' and not g.get('secondarytypes') and g.get('title'):
                albums.setdefault(simple(g['title']), g['title'])
    return next(iter(albums.values())) if len(albums) == 1 else None


def choisir(resultats, duree, connu):
    """Le nom de la chanson, ou None s'il y a un doute. « connu » : ce que les tags ou le nom du fichier disaient déjà."""
    groupes = {}
    for resultat in resultats:
        if resultat.get('score', 0) < SCORE_MIN:
            continue
        for e in resultat.get('recordings') or []:
            artiste = artiste_de(e)
            if artiste and e.get('title') and abs((e.get('duration') or duree) - duree) <= 10:
                groupes.setdefault((simple(artiste), simple_titre(e['title'])), []).append(e)
    if not groupes:
        return None
    poids = {g: sum(e.get('sources') or 1 for e in es) for g, es in groupes.items()}
    gagnant = max(poids, key=poids.get)
    if poids[gagnant] < ACCORD_MIN * sum(poids.values()):
        return None
    for champ, trouve in zip(('artist', 'title'), gagnant):
        dit = simple(connu.get(champ, ''))
        if dit and dit not in trouve and trouve not in dit and difflib.SequenceMatcher(None, dit, trouve).ratio() < 0.6:
            return None         # le fichier dit autre chose : on ne tranche pas
    enregistrements = groupes[gagnant]
    principal = max(enregistrements, key=lambda e: e.get('sources') or 1)
    nom = {'artist': propre(artiste_de(principal)), 'title': propre(principal['title'])}
    album = connu.get('album') or seul_album(enregistrements)
    return {**nom, 'album': propre(album)} if album else nom


def ecrire_tags(fichier, nom):
    """Met le nom dans la chanson, sans toucher au son. Le WAV, l'AIFF et l'AAC sont laissés comme ils sont."""
    import mutagen      # seulement ici : le reste marche sans lui
    try:
        f = mutagen.File(fichier, easy=True)
        if f is None or type(f).__name__ in ('AIFF', 'WAVE', 'AAC'):
            return
        champs = {'artist': 'Author', 'title': 'Title', 'album': 'WM/AlbumTitle'} if type(f).__name__ == 'ASF' else {}
        if f.tags is None:
            f.add_tags()
        for champ, valeur in nom.items():
            f[champs.get(champ, champ)] = [valeur]
        f.save()
    except (mutagen.MutagenError, KeyError, TypeError, ValueError) as e:
        print(f'tags pas écrits ({type(e).__name__})', file=sys.stderr)


def renommer(liste, chanson, nom, tags, debut='nom-'):
    """Écrit le nom dans une copie, puis elle prend sa place dans le bon dossier."""
    vieux = Path(os.fsdecode(chanson['chemin']))
    with tempfile.TemporaryDirectory(dir=IMPORT, prefix=debut) as dossier:
        copie = Path(dossier, 'copie' + vieux.suffix)
        shutil.copyfile(MUSIQUE / vieux, copie)
        ecrire_tags(copie, nom)
        chemin = ou_ranger({**tags, **nom}, vieux.stem, vieux.suffix)
        if chemin != vieux:
            chemin = place_libre(chemin)
        (MUSIQUE / chemin).parent.mkdir(parents=True, exist_ok=True)
        os.replace(copie, MUSIQUE / chemin)
    if chemin != vieux:
        (MUSIQUE / vieux).unlink()
    liste.noter(str(chemin), {**dict(chanson), 'tags': nom}, chanson['id'], 1)
    horodater(DETAILS, f'🏷 nom retrouvé : {vieux}  →  {chemin}')
    return str(chemin)


def tags_du_fichier(fichier):
    r = ffmpeg('ffprobe', '-of', 'json', '-show_entries', 'format_tags:stream_tags', *entree(fichier))
    if r is None or r.returncode:
        return {}
    infos = json.loads(r.stdout)
    tags = {}
    for source in [*(s.get('tags') for s in infos.get('streams', [])), infos.get('format', {}).get('tags')]:
        tags.update({k.lower(): propre(v).strip() for k, v in (source or {}).items()})
    return vrais_tags(tags)


def nommer_une(liste, chanson, cles):
    """Vrai si le nom a été trouvé."""
    resultats, duree = demander(cles, chanson)
    with verrou('musique'):
        actuelle = liste.base.execute('SELECT * FROM chansons WHERE id=? AND nom=0 AND chemin=? AND md5=?',
                                      (chanson['id'], chanson['chemin'], chanson['md5'])).fetchone()
        fichier = MUSIQUE / os.fsdecode(chanson['chemin'])
        if not actuelle or not fichier.exists():
            return False        # remplacée ou déplacée pendant la recherche
        tags = tags_du_fichier(fichier)
        nom = choisir(resultats, duree, {**deviner(fichier.stem), **tags})
        if nom and place() > fichier.stat().st_size:
            renommer(liste, actuelle, nom, tags)
            return True
        with liste.base:
            liste.base.execute('UPDATE chansons SET nom=2 WHERE id=?', (chanson['id'],))
        return False


def nommer():
    preparer()
    nettoyer('nom')
    liste = Liste()
    a_chercher = [r['id'] for r in liste.base.execute("SELECT id FROM chansons WHERE nom=0 AND acoustid != ''")]
    if not a_chercher:
        return
    combien = pluriel(len(a_chercher), 'chanson n\'a pas de nom complet', 'chansons n\'ont pas de nom complet')
    try:
        cles = json.loads(CLES_ACOUSTID.read_text())
    except OSError:
        print(f'🏷 {combien}. Pour que je cherche leur nom sur Internet :  importer-musique connecter', flush=True)
        return
    print(f'🏷 {combien}, je cherche sur Internet…', flush=True)
    avancement, trouvees = Avancement('Recherche des noms'), 0
    for i, numero in enumerate(a_chercher, 1):
        chanson = liste.base.execute('SELECT * FROM chansons WHERE id=?', (numero,)).fetchone()
        if chanson:
            trouvees += nommer_une(liste, chanson, cles)
        avancement.montrer(i, len(a_chercher))
    print(f'✔ Noms : {pluriel(trouvees, "retrouvé", "retrouvés")}, {len(a_chercher) - trouvees} pas trouvés avec certitude, laissés comme avant.', flush=True)


def connecter():
    if not os.access(MUSIQUE, os.W_OK) or os.getuid() == 0:
        raise Refus('❌ Lance cette commande avec ton utilisateur normal, pas avec sudo.')
    preparer()
    print('1. Va sur https://acoustid.org et connecte-toi (gratuit).\n'
          '2. « Register an application » (https://acoustid.org/new-application) : mets « Ma musique » et 1.0. Ça donne la première clé.\n'
          '3. « Get an API key » (https://acoustid.org/api-key) donne la deuxième, la tienne.\n')
    cles = {'application': input('Colle la clé de l\'application : ').strip(), 'utilisateur': input('Colle ta clé à toi : ').strip()}
    if not all(re.fullmatch(r'[\w-]{4,64}', c) for c in cles.values()):
        raise Refus('❌ Une des clés n\'a pas l\'air complète. Je n\'ai rien gardé.')
    CLES_ACOUSTID.unlink(missing_ok=True)
    with open(os.open(CLES_ACOUSTID, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as f:
        json.dump(cles, f)
    print('✔ Clés gardées sur la tour. Je cherche les noms maintenant (ton mot de passe peut être demandé).')
    subprocess.run(['sudo', 'systemctl', 'start', '--no-block', 'importer-musique-noms.service'], check=False)


def montrer(fichier, lignes, rien):
    try:
        print('\n'.join(fichier.read_text(encoding='utf-8').splitlines()[-lignes:]))
    except OSError:
        print(rien)


TRAVAUX = {'copier': copier_cle, 'trier': trier, 'nommer': nommer}


def main():
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))   # range les fichiers temporaires et démonte la clé
    action, *reste = sys.argv[1:] or ['etat']
    actions = {'cle': lire_cle, 'tri': lambda: sans_root('trier'), 'noms': lambda: sans_root('nommer')}
    try:
        if action in actions:
            actions[action](*reste)
        elif action == 'travail':
            try:
                TRAVAUX[reste[0]](*reste[1:])
            except Refus as e:
                print(e, flush=True)
        elif action == 'connecter':
            connecter()
        elif action == 'details':
            montrer(DETAILS, 200, 'Aucune chanson regardée pour l\'instant.')
        else:
            montrer(ETAT / 'journal.txt', 8, 'Aucune clé lue pour l\'instant. Branche ta clé dans la tour, ça part tout seul.')
    except Refus as e:
        if action == 'connecter':
            sys.exit(str(e))
        dire(str(e))


if __name__ == '__main__':
    main()
