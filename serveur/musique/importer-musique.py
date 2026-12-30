#!/usr/bin/python3 -I
"""Prend les nouvelles chansons d'une clé USB et les range dans /mnt/musique.

  importer-musique cle /dev/sdX1   lancé par systemd quand on branche une clé : copie les chansons, puis la clé peut partir
  importer-musique tri             lancé par systemd quand des chansons copiées attendent d'être triées
  importer-musique noms            lancé par systemd après le tri : cherche les pochettes qui manquent, sur Internet
  importer-musique reconnaitre     reconnaît au son les chansons à qui il manque un nom, et prépare une liste. Avec « tout » : toutes les chansons
  importer-musique liste-noms      montre la liste « ancien nom → nouveau nom »
  importer-musique appliquer-noms  change les noms de la liste, après un OUI
  importer-musique annuler-noms    remet les noms d'avant
  importer-musique annuler-corrections   remet les noms d'artistes et les titres d'avant les corrections automatiques
  importer-musique artiste "Album" "Artiste"   dit de qui est un album ou une chanson restés dans « À trier »
  importer-musique annuler-solo    remet les chansons seules dans leurs dossiers d'avant sur la tour. « remettre-solo » les regroupe de nouveau
  importer-musique doubles         montre les albums écrits de plusieurs façons, et les réunit après un OUI. « annuler-doubles » les remet comme avant
  importer-musique tout-ranger     fait tout : doublons mis de côté, albums, artistes, « Solo », « Humour » et pochettes
  importer-musique liste-doublons  montre les doublons mis de côté. « annuler-doublons » les remet
  importer-musique humour "nom"    met un long fichier dans « Humour »
  importer-musique bilan           combien d'albums ont une pochette, et ce qui reste à regarder
  importer-musique connecter       demande les clés d'AcoustID, pour reconnaître les chansons
  importer-musique ranger-cle      remet la musique du laptop au propre sur la clé, un dossier par album
  importer-musique details         ce qui a été fait de chaque chanson
  importer-musique                 affiche où c'est rendu

Rien n'est jamais écrit ni lancé sur la clé : elle est montée en lecture seule, et les chansons sont lues sans être root.
Une chanson est reconnue par son son, pas par son nom : la même en MP3 et en WAV compte pour une seule.
Le WAV et les autres formats sans perte deviennent des FLAC. Le MP3 et les autres formats avec perte restent comme ils sont.
"""

import array
import base64
import collections
import concurrent.futures
import datetime
import difflib
import errno
import fcntl
import functools
import hashlib
import html
import http.client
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
import threading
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
NOMS_ACCEPTES = IMPORT / 'noms-acceptes.json'    # les numéros des noms acceptés, pas encore tous écrits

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

# L'empreinte n'entend presque pas les basses. On les mesure à part, par rapport au reste de la chanson : une version rebassée est gardée
MESURES = {'tres_graves': 'lowpass=f=33,lowpass=f=33', 'graves': 'highpass=f=36,lowpass=f=70', 'reste': 'highpass=f=150,lowpass=f=1500'}
GRAVES_DIFFERENTS = 1.5     # décibels : le même enregistrement en MP3 et en FLAC change de moins de 0,3
LONG_MIX = 15 * 60          # secondes : un mix ou un album complet en un fichier. Il est un doublon seulement si c'est exactement le même son
EMPREINTE_ACOUSTID = 948    # nombres : AcoustID compare les 2 premières minutes
GRAVES_MIN = -30            # plus bas, il n'y a pas vraiment de basses à comparer
REBASSED = 'Rebassed'       # sur la clé et sur la tour : les versions aux basses changées, avec leurs Hz dans le nom
HZ = re.compile(r'\b([1-6]\d) ?[-,] ?([2-9]\d)(?!\d)')
REBASSEE = re.compile(r'rebass|bass ?boost|\d ?hz\b|[(\[][1-6]\d ?[-,] ?[2-9]\d(?!\d)', re.IGNORECASE)

PAS_SUDO = '❌ Lance cette commande avec ton utilisateur normal, pas avec sudo.'
ANNULE = 'Annulé. Je n\'ai rien changé.'


class Refus(Exception):
    """Un problème à expliquer simplement à la personne."""


# Les noms qui ne veulent rien dire, mis par les logiciels quand ils ne connaissent pas la chanson
FAUX_NOM = re.compile(r'(unknown|inconnue?|(unknown|no) (artist|title|album)|(artiste|titre|album) inconnue?|untitled|sans titre|n/a|'
                      r'(audio ?)?(track|piste|titre|title) ?\d*)', re.IGNORECASE)
SITE_WEB = re.compile(r'www\.|https?:|\.(com|net|org|ru|info)\b', re.IGNORECASE)
# Ce qu'on sait du nom d'une chanson : il manque quelque chose, il est complet, ou le son a été comparé et rien n'est à changer
NOM_INCOMPLET, NOM_COMPLET, NOM_COMPARE = 0, 1, 2
SCORE_FORT, ACCORD_FORT, SOURCES_FORT = 0.95, 0.8, 5    # il en faut plus pour remplacer un nom qui existe déjà
ACOUSTID = 'https://api.acoustid.org/v2/lookup'
SCORE_MIN = 0.9             # en dessous, AcoustID n'est pas assez sûr
ACCORD_MIN = 0.6            # la part des sources qui doivent donner le même artiste et le même titre
MUSICBRAINZ = 'https://musicbrainz.org/ws/2/release-group/'
ENREGISTREMENTS = 'https://musicbrainz.org/ws/2/recording/'
POCHETTES = 'https://coverartarchive.org/release-group/'
NUMERO_MB = re.compile(r'[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}')
AUDIODB = 'https://www.theaudiodb.com/api/v1/json/123/searchalbum.php'      # la clé gratuite, la même pour tout le monde
AUDIODB_ARTISTE = 'https://www.theaudiodb.com/api/v1/json/123/search.php'
ADRESSE_AUDIODB = re.compile(r'https://(\w+\.)?theaudiodb\.com/images/[\w/.-]+')
DEEZER = 'https://api.deezer.com/search'      # sans compte. Seulement quand les autres sites n'ont pas l'image
ADRESSE_DEEZER = re.compile(r'https://[\w-]+\.dzcdn\.net/images/(?:cover|artist)/\w+/[\w.-]+')     # sans numéro d'image, c'est leur image vide
NOUVEL_ESSAI = (10, 20, 40)  # minutes avant de redemander les pochettes à un site qui ne répondait pas
CHANSONS_CHERCHEES, DISQUES_ESSAYES = 4, 6     # pour trouver l'image d'un artiste par ses chansons
POCHETTE_MAX = 8 * MO
EN_MEME_TEMPS = 8           # albums cherchés à la fois : le site des images est lent, mais il n'a pas de limite
RATES_MAX = 10              # albums de suite sans réponse : le site est en panne
DESORDRE = 'Musique-laptop'  # sur la clé : ce que copier-musique.bat a pris sur le laptop
ALBUMS, ARTISTES = 'Albums', 'Artistes'     # sur la clé : les vrais albums et les compilations, et les chansons seules d'un artiste
PAPA = 'Laptop de papa'      # sur la clé : des documents en transit, pas de la musique. On n'y lit rien et on n'y change rien
SOLO = 'Solo'                # sur la clé et sur la tour : les chansons seules, sans album ou inconnues
LOT = 20                     # chansons regroupées à la fois
SANS_SOLO = IMPORT / 'sans-solo'    # écrit par annuler-solo : la tour ne regroupe plus rien
SANS_CORRECTIONS = IMPORT / 'sans-corrections'  # écrit par annuler-corrections
DOUBLES_ACCEPTES = IMPORT / 'doubles-acceptes'      # écrit après un OUI : les albums écrits de plusieurs façons sont réunis
SOLO_VERIFIE = IMPORT / 'solo-verifie'
CLE_DEMANDEE = IMPORT / 'cle-demandee'      # la clé doit rester branchée après la copie
ESSAI_CLE, CALME, ATTENTE_CLE = 15, 3, 240     # secondes entre deux essais, essais tranquilles avant de commencer, essais sans clé (une heure)
IMAGES_GARDEES = IMPORT / 'images-gardees'      # celles des dossiers qui viennent d'être vidés
IMAGES_CHERCHEES = IMPORT / 'images-cherchees-2'       # les images introuvables ont été cherchées de nouveau, une fois. Le numéro change quand la recherche s'améliore
DESSINS = Path('/usr/local/share/importer-musique')     # solo.jpg, rebassed.jpg, et album.jpg quand rien n'a été trouvé
DOUBLONS_ACCEPTES = IMPORT / 'doublons-acceptes'    # écrit par tout-ranger : la vidéo et l'audio d'une même chanson deviennent une seule chanson
DOSSIERS_LUS = IMPORT / 'dossiers-lus.json'         # les chansons sans nom complet dont le dossier ne dit rien : relues seulement si quelque chose change
PHOTOS_ACCEPTEES = IMPORT / 'photos-acceptees'      # écrit par mettre-photos : chaque chanson prend l'image de son dossier
PHOTOS_AVANT = IMPORT / 'photos-avant'      # les images qui étaient dans les chansons et dans les dossiers
PHOTOS_VUES = IMPORT / 'photos-vues.json'       # les pochettes déjà regardées, pour trouver les images de vidéo
LOGOS = IMPORT / 'logos-mis.txt'        # la somme des images qui ne sont pas de vraies pochettes, une fois rapetissées
IMAGE_DIFFERENTE = 12               # bits sur 64 : au-delà, deux images ne montrent pas la même chose
DOUTES = {'video': '❓ Une image de vidéo, et je n\'ai pas trouvé la vraie', 'melange': '❓ Prise d\'une seule chanson, et je n\'ai pas trouvé la vraie',
          'differente': '❓ Pas comme la pochette officielle, peut-être une autre édition (pas changée)'}
PHOTO_MAX = 500                     # pixels : une radio de char n'affiche pas toujours une plus grosse image
DOUBLONS = IMPORT / 'doublons'      # ce qui a été mis de côté. Rien n'y est effacé
IMAGES = IMPORT / 'images'          # les pochettes de « Solo » et « Rebassed » faites par la personne, prises sur sa clé
REMIX_REPRIS = IMPORT / 'remix-repris'
HUMOUR = 'Humour'           # les spectacles et les sketchs : à part de la musique
# Seulement pour les fichiers de plus de 15 minutes. Une chanson n'est jamais regardée
MOTS_HUMOUR = re.compile(r'\b(humou?r|humoristes?|comi(que|c|cs)|comed(y|ie|ian)|stand ?up|sketch(es|s)?|one (wo)?man show|juste pour rire|just for laughs|spectacle|'
                         r'jean marc parent|martin matte|louis jose houde|mike ward|peter macleod|patrick huard|lise dion|rachid badouri|michel barrette|'
                         r'francois perusse|stephane rousseau|claudine mercier|laurent paquin|philippe laprise|maxim martin|daniel lemire|yvon deschamps|'
                         r'denis drolet|guy nantel|jean michel anctil|mario jean|gad elmaleh|florence foresti|kevin hart|eddie murphy|dave chappelle|bill burr|'
                         r'george carlin|russell peters|jean marie bigard|jamel debbouze|francois morency|francois massicotte|andre sauve|mariana mazza|'
                         r'adib alkhalidey|sugar sammy|robin williams|chris rock|les grandes gueules|rock et belles oreilles|ding et dong)\b')
MOTS_MUSIQUE = re.compile(r'\b(mega ?mix|mix(ed)?|dj|medley|full album|album|cd|hits|music|musique|dance|remix|songs?|chansons?|concert|live|playlist|vol(ume)?)\b')
VIDEO = re.compile(r'\b(official|officiel(le)?|oficial|video|videoclip|clip|clipe|audio|lyrics?|letra|paroles|visuali[sz]er|hq|hd|4k)\b')
RATES_DE_SUITE = 20
ECART_AUDIO = 5              # secondes : deux copies de la même chanson. Un montage de DJ est plus long ou plus court
ECART_VIDEO = 15            # secondes : au-delà, ce n'est peut-être pas la même version
PETIT = 2                    # chansons : en dessous de trois, « Album (Deluxe) » est un morceau de « Album »
COLLABORATION = re.compile(r', | & | and | et | x | vs\.? | with | avec | / ', re.IGNORECASE)
VARIES = 'Various Artists'   # le nom que Jellyfin et MusicBrainz donnent à l'artiste d'une compilation
ROMAINS = {'ii': '2', 'iii': '3', 'iv': '4', 'vi': '6', 'vii': '7', 'viii': '8', 'ix': '9'}
NOMS_VARIES = {'various artists', 'various', 'artistes varies', 'divers artistes', 'va', 'v a'}
# Trop d'artistes ont un album de ce nom : des chansons qui le partagent ne font pas une compilation
ALBUM_BANAL = re.compile(r'(the |les )?((very |tout )?best( of)?|(greatest|grands|plus grands) (hits|succes)|hits|gold|live|unplugged|singles?|'
                         r'(ultimate |essential )?collection|anthology|essentials?|demos?|remix(es)?|ep)')
# « Album inconnu (2014-11-24 11-28-35) », le nom que Windows donne à un CD qu'il ne connaît pas
ALBUM_INCONNU = re.compile(r'(album inconnu|unknown album)( \d+)*')
# Ce que Jellyfin regarde pour regrouper des chansons dans un album
CHAMPS_ALBUM = ('album', 'album_artist', 'track', 'disc', 'mb_album', 'mb_artiste', 'mb_groupe')
# Les autres noms de « artiste de l'album » dans une chanson
ARTISTE_ALBUM = {'albumartist', 'album artist', 'album_artist'}
# Jellyfin lit ce fichier : il garde le nom « Solo » et ne cherche pas une pochette au hasard sur Internet
FICHE_SOLO = f'<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n<album>\n  <title>{SOLO}</title>\n  <albumartist>{VARIES}</albumartist>\n  <lockdata>true</lockdata>\n</album>\n'
# Des dossiers qui ne sont pas des albums, comparés avec simple()
PAS_ALBUM = {'albums', 'artistes', 'solo', 'rebassed', 'musique laptop', 'musique', 'musiques', 'ma musique', 'music', 'my music', 'mp3', 'flac', 'wav', 'chansons', 'songs',
             'divers', 'autres', 'nouveau dossier', 'new folder', 'telechargements', 'downloads', 'itunes', 'itunes media', 'playlist', 'playlists'}
# « Album (Disc 2) », « Album CD2 »
FIN_DISQUE = re.compile(r'(?<=\S)[\s,:([-]+(?:cd|dis[ck]|disque) ?(\d{1,2})[)\]]?$', re.IGNORECASE)
DISQUE = re.compile(r'(cd|dis[ck]|disque) ?\d{1,2}', re.IGNORECASE)
ANNEE = re.compile(r'[(\[]\d{4}[)\]]$')
PISTE = re.compile(r'(?:\d-)?(\d{1,2})(?: ?[-._)] ?| +)(?=\S)')
PART_ALBUM = 0.8            # la part des chansons d'un dossier qui doivent dire la même chose
PAUSE = 0.4                 # secondes entre deux demandes : AcoustID en permet 3 par seconde


class SiteMuet(Exception):
    """Un site ne répond pas pour un album : les autres albums continuent."""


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


class Rates:
    """Une chanson qui pose problème reste où elle est, et le travail continue. Trop de ratés de suite : c'est le disque, il faut s'arrêter."""
    def __init__(self):
        self.chansons, self.de_suite = set(), 0

    def tenter(self, liste, numero, action, *args):
        """Le résultat de l'action, ou None si elle a raté."""
        if numero in self.chansons:
            return None
        try:
            resultat = action(*args)
        except Exception as e:
            self.chansons.add(numero)
            self.de_suite += 1
            chanson = None if isinstance(e, sqlite3.Error) else liste.chanson(numero)
            horodater(DETAILS, f'⚠ laissée où elle est ({type(e).__name__} : {e}) : {os.fsdecode(chanson["chemin"]) if chanson else numero}')
            if self.de_suite >= RATES_DE_SUITE:
                raise
            return None
        self.de_suite = 0
        return resultat


RATES = Rates()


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


def monter(appareil, systeme, dossier, ecrire=None):
    """En lecture seule, sauf si « ecrire » donne l'utilisateur qui va ranger la clé."""
    if systeme not in SYSTEMES:
        raise Refus(f'❌ Je ne sais pas lire cette clé (format « {systeme or "inconnu"} »). Mets tes chansons sur une clé en ExFAT ou en FAT32. Ne formate pas celle-ci avant d\'avoir copié ce qu\'il y a dessus.')
    dossier.mkdir(parents=True, exist_ok=True)
    for sorte, option in SYSTEMES[systeme]:
        mode = 'ro'
        if ecrire:
            mode = 'rw' if sorte.startswith('ext') or sorte == 'hfsplus' else f'rw,uid={ecrire.st_uid},gid={ecrire.st_gid}'
            option = option.replace('noload', '')
        options = ','.join(filter(None, [mode, 'nosuid,nodev,noexec', option]))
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


def completer_en_service():
    """Une erreur imprévue n'arrête pas la nuit : ça reprend tout seul où c'était rendu."""
    for minutes in (1, 5, 15, 30, 0):
        try:
            return sans_root('completer')
        except Refus:
            if not minutes:
                raise
            dire(f'⏳ Une erreur a coupé le rangement. Je reprends tout seul où j\'étais rendu dans {minutes} min.')
            time.sleep(60 * minutes)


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
        nom = re.sub(r'\\(.)', r'\1', infos.get('LABEL') or 'sans nom')     # blkid écrit « USB\ DISK »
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


def mesures(dossier):
    """Le filtre de ffmpeg qui écrit le volume de chaque bande de « MESURES » dans un fichier."""
    volume = 'asetnsamples=4000,astats=metadata=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level'
    bandes = ''.join(f';[{nom}_]{filtre},{volume}:file={dossier}/{nom}[{nom}]' for nom, filtre in MESURES.items())
    return f'[{SON}]aresample=4000,asplit={len(MESURES)}' + ''.join(f'[{nom}_]' for nom in MESURES) + bandes


def niveau(fichier):
    """Le volume moyen de toute la chanson, en décibels : la dernière ligne écrite par ffmpeg."""
    valeurs = re.findall(r'RMS_level=(-?[\d.]+)', fichier.read_text()) if fichier.exists() else []
    return max(float(valeurs[-1]), -90) if valeurs else -90


def memes_graves(a, b):
    return bool(a and b) and all(abs(float(x) - float(y)) <= GRAVES_DIFFERENTS for x, y in zip(a.split(), b.split()))


def versions_differentes(a, b):
    """Vrai si les noms disent que ce sont deux versions : une seule est rebassée, ou elles n'ont pas les mêmes Hz."""
    if bool(REBASSEE.search(a)) != bool(REBASSEE.search(b)):
        return True
    hz_a, hz_b = set(HZ.findall(a)), set(HZ.findall(b))
    return bool(REBASSEE.search(a) and hz_a and hz_b and not hz_a & hz_b)


def familles(nom):
    """Ce que le nom dit de la version : remix, concert, megamix…"""
    return {VERSIONS[m] for m in mots_du_nom(SANS_VERSION.sub('', nom)) if m in VERSIONS}


def remix_different(nom, chanson, liste):
    """Vrai si un seul des deux noms parle d'un remix : même si le son est presque pareil, les deux sont gardées."""
    dit = familles(Path(nom).stem)
    return all(dit != familles(Path(c).stem) for c in liste.noms_connus(chanson).split(' / '))


def mesurer_graves(fichier):
    """Les basses de la chanson par rapport au reste, ou '' si ça ne marche pas. C'est long : seulement quand deux chansons se ressemblent."""
    with tempfile.TemporaryDirectory(dir=IMPORT, prefix='tri-') as temp:
        r = ffmpeg('ffmpeg', *entree(fichier), '-filter_complex', mesures(temp),
                   *(x for nom in MESURES for x in ('-map', f'[{nom}]', '-f', 'null', '-')))
        if r is None or r.returncode:
            return ''
        niveaux = {nom: niveau(Path(temp, nom)) for nom in MESURES}
    return ' '.join(f'{max(niveaux[n] - niveaux["reste"], GRAVES_MIN):.2f}' for n in ('tres_graves', 'graves'))


def pour_acoustid(empreinte):
    """Le début de l'empreinte, écrit comme AcoustID le demande (le format compressé de Chromaprint, algorithme 1)."""
    nombres = array.array('I', empreinte)[:EMPREINTE_ACOUSTID]
    normaux, exceptions, avant = [], [], 0
    for nombre in nombres:
        change, dernier, avant = nombre ^ avant, 0, nombre
        for bit in range(1, 33):
            if change >> (bit - 1) & 1:
                normaux.append(min(bit - dernier, 7))
                if bit - dernier >= 7:
                    exceptions.append(bit - dernier - 7)
                dernier = bit
        normaux.append(0)
    octets = bytes([1]) + len(nombres).to_bytes(3, 'big') + en_bits(normaux, 3) + en_bits(exceptions, 5)
    return base64.urlsafe_b64encode(octets).decode('ascii').rstrip('=')


def en_bits(valeurs, taille):
    total = sum(v << (i * taille) for i, v in enumerate(valeurs)) if len(valeurs) < 64 else int(''.join(f'{v:0{taille}b}' for v in reversed(valeurs)), 2)
    return total.to_bytes((len(valeurs) * taille + 7) // 8, 'little')


def ecouter(fichier):
    """Donne (la somme de contrôle du son exact, son empreinte, vrai s'il y a eu des erreurs), ou None. Une seule lecture donne tout."""
    with tempfile.TemporaryDirectory(dir=IMPORT, prefix='tri-') as temp:
        r = ffmpeg('ffmpeg', *entree(fichier), '-map', SON, '-c:a', 'pcm_s24le', '-f', 'md5', f'{temp}/md5',
                   '-map', SON, '-ac', '2', '-f', 'chromaprint', '-fp_format', 'raw', f'{temp}/empreinte')
        if r is None or r.returncode:
            return None
        return Path(temp, 'md5').read_text().strip(), Path(temp, 'empreinte').read_bytes(), bool(r.stderr.strip())


def survoler(fichier):
    """Comme « ecouter », pour un long mix : on vérifie que le début se lit, et la somme de contrôle vient du son encore compressé."""
    debut = ffmpeg('ffmpeg', *entree(fichier), '-map', SON, '-t', '20', '-f', 'null', '-')
    r = ffmpeg('ffmpeg', *entree(fichier), '-map', SON, '-c', 'copy', '-f', 'md5', '-')
    if not debut or debut.returncode or not r or r.returncode:
        return None
    return f'long {r.stdout.decode().strip()}', b'', False


def lire_infos(fichier):
    """Donne (ce que dit ffprobe, sa première piste de son), ou (None, None)."""
    r = ffmpeg('ffprobe', '-of', 'json', '-show_format', '-show_streams', *entree(fichier))
    if r is None or r.returncode:
        return None, None
    infos = json.loads(r.stdout)
    return infos, next((s for s in infos.get('streams', []) if s.get('codec_type') == 'audio'), None)


def analyser(fichier):
    """Ce qu'on sait d'une chanson, ou None si elle ne se lit pas."""
    infos, son = lire_infos(fichier)
    if not son:
        return None
    sans_perte = bool(SANS_PERTE.match(son.get('codec_name', '')))
    long_mix = not sans_perte and float(infos['format'].get('duration') or 0) > LONG_MIX
    entendu = survoler(fichier) if long_mix else ecouter(fichier)
    if not entendu:
        return None
    md5, empreinte, erreurs = entendu
    if md5.endswith('d41d8cd98f00b204e9800998ecf8427e'):    # aucun son
        return None
    tags = {}
    for source in (son.get('tags'), infos['format'].get('tags')):
        tags.update({k.lower(): propre(v).strip() for k, v in (source or {}).items()})
    abimee = sans_perte and erreurs          # les MP3 ont souvent de petites erreurs sans importance
    return {
        'md5': md5, 'empreinte': empreinte, 'acoustid': pour_acoustid(empreinte) if empreinte else '', 'tags': vrais_tags(tags),
        'graves': '', 'fichier': fichier,
        'abimee': abimee,
        'sans_perte': sans_perte and not abimee,
        'debit': 0 if abimee else int(son.get('bit_rate') or infos['format'].get('bit_rate') or 0),
        'a_convertir': sans_perte and not abimee and infos['format']['format_name'] != 'flac',
        'bits16': son.get('sample_fmt') in ('u8', 'u8p', 's16', 's16p'),
        'pochette': next((s['index'] for s in infos['streams'] if s.get('disposition', {}).get('attached_pic')), None),
    }


def vrais_tags(tags):
    """Les tags, sans les faux noms comme « Unknown Artist », « Piste 3 » ou l'adresse d'un site, et sans l'album « Solo » de la tour."""
    if tags.get('album') == SOLO and tags.get('album_artist') == VARIES:
        tags = {k: v for k, v in tags.items() if k not in ('album', 'album_artist')}
    return {k: v for k, v in tags.items()
            if k not in ('artist', 'album_artist', 'title', 'album') or (v and not FAUX_NOM.fullmatch(v) and not SITE_WEB.search(v))}


def est_nommee(tags):
    return bool(tags.get('artist') and tags.get('title'))


def douteux(nom):
    """Un nom d'un seul mot peut être un vrai (« Thriller ») ou ne rien vouloir dire (« asnosfbaosfd ») : le son décide."""
    return len(simple(nom).split()) <= 1


def etat_nom(tags):
    return NOM_COMPLET if est_nommee(tags) and tags.get('album') else NOM_INCOMPLET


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
    nom = re.sub(r'^[(\[][^)\]]*[)\]] ?', '', nom)      # « (17-28Hz) Artiste - Titre »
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
    album = nom_de_fichier(tags.get('album') or '')
    if not artiste or not titre:
        return Path(A_TRIER, album, (nom_de_fichier(nom) or 'chanson') + extension)
    piste = re.match(r'\d+', tags.get('track', ''))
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
        try:        # sans ça, chaque petite note attend que le disque ait tout écrit, y compris les chansons copiées
            self.base.execute('PRAGMA journal_mode = WAL')
        except sqlite3.OperationalError:
            pass    # une autre commande lit la liste : ce sera pour la prochaine fois
        self.base.execute('PRAGMA synchronous = NORMAL')
        self.base.executescript("""
            CREATE TABLE IF NOT EXISTS chansons (id INTEGER PRIMARY KEY AUTOINCREMENT, chemin BLOB UNIQUE, taille INTEGER, date INTEGER,
                md5 TEXT, empreinte BLOB, sans_perte INTEGER, debit INTEGER);
            CREATE INDEX IF NOT EXISTS par_md5 ON chansons (md5);
            CREATE INDEX IF NOT EXISTS par_longueur ON chansons (length(empreinte));
            CREATE TABLE IF NOT EXISTS vues (cle TEXT, chemin BLOB, taille INTEGER, date INTEGER, chanson INTEGER,
                PRIMARY KEY (cle, chemin));
            CREATE TABLE IF NOT EXISTS propositions (id INTEGER PRIMARY KEY AUTOINCREMENT, chanson INTEGER UNIQUE, nom TEXT);
            CREATE TABLE IF NOT EXISTS renommees (chanson INTEGER PRIMARY KEY, chemin BLOB, tags TEXT);
            CREATE TABLE IF NOT EXISTS regroupees (chanson INTEGER PRIMARY KEY, chemin BLOB, tags TEXT);
            CREATE TABLE IF NOT EXISTS albums (dossier BLOB PRIMARY KEY, chansons INTEGER, annee TEXT);
            CREATE TABLE IF NOT EXISTS noms (chanson INTEGER PRIMARY KEY, date INTEGER, artiste TEXT, titre TEXT, disque INTEGER);
            CREATE TABLE IF NOT EXISTS doublons (chanson INTEGER PRIMARY KEY, garde INTEGER, a_cote TEXT, avant TEXT);
            CREATE TABLE IF NOT EXISTS corrigees (chanson INTEGER PRIMARY KEY, chemin BLOB, tags TEXT, fait TEXT);
            CREATE TABLE IF NOT EXISTS humour (chanson INTEGER PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS photos (chanson INTEGER PRIMARY KEY, avant TEXT, mise TEXT, date INTEGER);
            CREATE TABLE IF NOT EXISTS fichiers (somme BLOB PRIMARY KEY, chanson INTEGER);
            CREATE TABLE IF NOT EXISTS ecrites (cle TEXT, chemin BLOB, taille INTEGER, date INTEGER, chanson INTEGER,
                tour_taille INTEGER, tour_date INTEGER, PRIMARY KEY (cle, chemin));
            CREATE TABLE IF NOT EXISTS attente (id INTEGER PRIMARY KEY AUTOINCREMENT, cle TEXT, chemin BLOB, taille INTEGER, date INTEGER);""")
        if 'nom' not in {c['name'] for c in self.base.execute('PRAGMA table_info(chansons)')}:
            with self.base:
                self.base.execute('ALTER TABLE chansons ADD COLUMN acoustid TEXT')
                self.base.execute('ALTER TABLE chansons ADD COLUMN nom INTEGER DEFAULT 1')
        if 'graves' not in {c['name'] for c in self.base.execute('PRAGMA table_info(chansons)')}:
            with self.base:
                self.base.execute('ALTER TABLE chansons ADD COLUMN graves TEXT')
                # Des versions rebassées ont pu passer pour des doublons : ces fichiers seront repris sur la clé et comparés de nouveau
                self.base.execute('DELETE FROM vues WHERE chanson IN (SELECT chanson FROM vues WHERE chanson != 0 GROUP BY chanson HAVING count(*) > 1)')
        if 'pochette' not in {c['name'] for c in self.base.execute('PRAGMA table_info(albums)')}:
            with self.base:     # vide : l'album sera regardé de nouveau, avec le deuxième site
                self.base.execute('ALTER TABLE albums ADD COLUMN pochette INTEGER')
        if self.base.execute('PRAGMA user_version').fetchone()[0] < 1:
            with self.base:
                self.base.execute('UPDATE chansons SET taille = -1')        # une ancienne version : tout est relu une fois
                self.base.execute('PRAGMA user_version = 1')

    def noter(self, chemin, infos, numero=None, nom=None):
        s = (MUSIQUE / chemin).stat()
        nom = etat_nom(infos['tags']) if nom is None else nom
        valeurs = (os.fsencode(chemin), s.st_size, s.st_mtime_ns, infos['md5'], infos['empreinte'], infos['sans_perte'], infos['debit'],
                   infos['acoustid'], nom, infos['graves'] or '')
        with self.base:
            if numero:
                self.base.execute('UPDATE chansons SET chemin=?, taille=?, date=?, md5=?, empreinte=?, sans_perte=?, debit=?, acoustid=?, nom=?, graves=? '
                                  'WHERE id=?', (*valeurs, numero))
                return numero
            return self.base.execute('INSERT INTO chansons (chemin, taille, date, md5, empreinte, sans_perte, debit, acoustid, nom, graves) '
                                     'VALUES (?,?,?,?,?,?,?,?,?,?)', valeurs).lastrowid

    def deplacer(self, chanson, chemin, etat):
        """La même chanson, à une autre place ou avec d'autres étiquettes. Son son n'a pas changé."""
        s = (MUSIQUE / chemin).stat()
        with self.base:
            self.base.execute('UPDATE chansons SET chemin=?, taille=?, date=?, nom=? WHERE id=?',
                              (os.fsencode(chemin), s.st_size, s.st_mtime_ns, etat, chanson['id']))

    def relire(self, chemin, s, connue, disparues):
        """Analyse un fichier nouveau ou changé."""
        inchangee = bool(connue) and (connue['taille'], connue['date']) == (s.st_size, s.st_mtime_ns)
        infos = None if inchangee else analyser(MUSIQUE / os.fsdecode(chemin))
        if not infos:
            return
        numero, nom = connue['id'] if connue else disparues.pop(infos['md5'], None), None
        if numero and not connue and not chemin.startswith(os.fsencode(SOLO + '/')):
            nom = NOM_COMPLET       # la personne l'a déplacée elle-même : son classement est le bon
            with self.base:
                self.base.execute('UPDATE regroupees SET chemin=? WHERE chanson=?', (chemin, numero))
        self.noter(os.fsdecode(chemin), infos, numero, nom)

    def mettre_a_jour(self):
        """Suit ce que la personne a ajouté, déplacé ou effacé elle-même dans le dossier de musique."""
        connues = {r['chemin']: r for r in self.base.execute('SELECT id, chemin, taille, date, md5 FROM chansons')}
        presentes = {os.fsencode(os.path.relpath(f, MUSIQUE)): s for f, s in chansons_du_dossier(MUSIQUE)}
        disparues = {r['md5']: r['id'] for c, r in connues.items() if c not in presentes}
        for chemin, s in presentes.items():
            self.relire(chemin, s, connues.get(chemin), disparues)
        with self.base:
            self.base.executemany('DELETE FROM chansons WHERE id=?', [(i,) for i in disparues.values()])

    def chanson(self, numero):
        return self.base.execute('SELECT * FROM chansons WHERE id=?', (numero,)).fetchone()

    def regroupee(self, chanson):
        """Donne (son chemin, ses étiquettes d'album) avant que la tour la mette dans « Solo » ou dans une compilation, ou (None, {})."""
        r = self.base.execute('SELECT chemin, tags FROM regroupees WHERE chanson=?', (chanson['id'],)).fetchone()
        return (Path(os.fsdecode(r['chemin'])), json.loads(r['tags'])) if r else (None, {})

    def origine(self, chanson):
        """Le chemin de la chanson d'après son propre nom, même si elle est dans « Solo »."""
        return self.regroupee(chanson)[0] or Path(os.fsdecode(chanson['chemin']))

    def tags(self, chanson):
        """Ses vrais tags, même si elle est dans « Solo »."""
        tags = tags_du_fichier(MUSIQUE / os.fsdecode(chanson['chemin']))
        for champ, valeur in self.regroupee(chanson)[1].items():
            tags.pop(champ, None)
            if valeur:
                tags[champ] = propre(valeur[0]).strip()
        return vrais_tags(tags)

    def retenir(self, chanson, etiquettes_avant):
        """Avant de regrouper une chanson. Si une panne a coupé un essai, ce qui avait été retenu est le bon."""
        chemin, deja = self.regroupee(chanson)
        with self.base:
            self.base.execute('INSERT OR REPLACE INTO regroupees VALUES (?,?,?)',
                              (chanson['id'], os.fsencode(chemin) if chemin else chanson['chemin'], json.dumps({**etiquettes_avant, **deja})))

    def graver(self):
        """Attend que tout ce qui est noté soit vraiment sur le disque, même si le courant manque juste après."""
        self.base.execute('PRAGMA synchronous = FULL')
        with self.base:
            self.base.execute('CREATE TABLE IF NOT EXISTS grave (date INTEGER)')
            self.base.execute('DELETE FROM grave')
            self.base.execute('INSERT INTO grave VALUES (?)', (time.time_ns(),))
        self.base.execute('PRAGMA synchronous = NORMAL')

    def oublier_regroupee(self, numero):
        with self.base:
            self.base.execute('DELETE FROM regroupees WHERE chanson=?', (numero,))

    def nom_lu(self, chanson):
        """(artiste, titre) d'après la chanson, ou d'après le nom du fichier. Noté dans la liste, pour ne pas relire 9000 fichiers à chaque fois."""
        note = self.base.execute('SELECT artiste, titre FROM noms WHERE chanson=? AND date=?', (chanson['id'], chanson['date'])).fetchone()
        if note:
            return note['artiste'], note['titre']
        fichier, origine = MUSIQUE / os.fsdecode(chanson['chemin']), self.origine(chanson)
        lues = {**(lire_etiquettes(fichier) if fichier.is_file() else {}), **self.regroupee(chanson)[1]}
        disque = re.match(r'\s*(\d{1,2})', (lues.get('disc') or [''])[0])
        lues = vrais_tags({k: propre(lues[k][0]).strip() for k in ('artist', 'title') if lues.get(k)})
        nom = {**deviner(origine.stem), **lues}
        if not nom.get('artist') and len(origine.parts) > 1 and origine.parts[0] not in (A_TRIER, SOLO):
            nom['artist'] = origine.parts[0]
        with self.base:
            self.base.execute('INSERT OR REPLACE INTO noms VALUES (?,?,?,?,?)',
                              (chanson['id'], chanson['date'], nom.get('artist', ''), nom.get('title', ''), int(disque[1]) if disque else None))
        return nom.get('artist', ''), nom.get('title', '')

    def disque_de(self, chanson):
        """Le numéro du disque, d'après l'album ou les étiquettes de la chanson, ou None."""
        origine = self.origine(chanson)
        dit = FIN_DISQUE.search(origine.parts[1]) if len(origine.parts) == 3 else None
        if dit:
            return int(dit[1])
        self.nom_lu(chanson)
        return self.base.execute('SELECT disque FROM noms WHERE chanson=?', (chanson['id'],)).fetchone()[0]

    def noms_connus(self, chanson):
        """Le nom de la chanson sur la tour, et tous ceux qu'elle avait sur les clés."""
        vues = self.base.execute('SELECT chemin FROM vues WHERE chanson=? ORDER BY chemin', (chanson['id'],))
        return ' / '.join(os.fsdecode(c) for c in (chanson['chemin'], *(r['chemin'] for r in vues)))

    def graves_de(self, chanson):
        """Les basses d'une chanson de la tour, mesurées la première fois qu'une autre lui ressemble."""
        graves = chanson['graves'] or mesurer_graves(MUSIQUE / os.fsdecode(chanson['chemin']))
        if graves != chanson['graves']:
            with self.base:
                self.base.execute('UPDATE chansons SET graves=? WHERE id=?', (graves, chanson['id']))
        return graves

    def meme_version(self, infos, nom, chanson):
        if not meme_son(infos['empreinte'], chanson['empreinte']) or not fiable(chanson['empreinte']) \
                or versions_differentes(nom, self.noms_connus(chanson)) or remix_different(nom, chanson, self):
            return False
        infos['graves'] = infos['graves'] or mesurer_graves(infos['fichier'])
        return memes_graves(infos['graves'], self.graves_de(chanson))

    def fichiers_connus(self):
        """{somme de contrôle d'un fichier : sa chanson} : le laptop a souvent plusieurs copies exactes du même fichier."""
        return dict(self.base.execute('SELECT somme, chanson FROM fichiers WHERE chanson IN (SELECT id FROM chansons)').fetchall())

    def noter_fichier(self, somme, numero):
        with self.base:
            self.base.execute('INSERT OR REPLACE INTO fichiers VALUES (?,?)', (somme, numero))

    def trouver(self, infos, nom):
        exacte = self.base.execute('SELECT * FROM chansons WHERE md5=?', (infos['md5'],)).fetchone()
        if exacte or not fiable(infos['empreinte']):
            return exacte
        n = len(infos['empreinte'])
        proches = self.base.execute('SELECT * FROM chansons WHERE length(empreinte) BETWEEN ? AND ?', (n - ECART * 4, n + ECART * 4))
        return next((r for r in proches.fetchall() if self.meme_version(infos, nom, r)), None)

    def deja_vue(self, cle, chemin, s):
        """Vrai si ce fichier de la clé attend d'être trié, est illisible, ou est encore dans la musique."""
        fichier = (cle, chemin, s.st_size, s.st_mtime_ns)
        if self.base.execute('SELECT 1 FROM attente WHERE cle=? AND chemin=? AND taille=? AND date=?', fichier).fetchone():
            return True
        if self.base.execute('SELECT 1 FROM ecrites WHERE cle=? AND chemin=? AND taille=? AND date=? AND (chanson IN (SELECT id FROM chansons) '
                             'OR chanson IN (SELECT chanson FROM doublons WHERE garde != 0))', (cle, cle_du_chemin(chemin), *fichier[2:])).fetchone():
            return True         # la tour l'a mise là elle-même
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
    """Les vrais fichiers de musique, sans suivre les liens, et sans les dossiers cachés ni les « ._ » du Mac. Une chanson peut commencer par « .. »."""
    for dossier, sous_dossiers, fichiers in os.walk(racine):
        sous_dossiers[:] = sorted(d for d in sous_dossiers if not d.startswith(('.', '$')) and d not in ('System Volume Information', PAPA))
        for nom in sorted(fichiers):
            if nom.startswith('._') or os.path.splitext(nom)[1].lower() not in EXTENSIONS:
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
    """Dit où c'est rendu : après une minute, puis une fois par 5 %, et au moins toutes les 10 minutes, avec le temps qui reste."""
    def __init__(self, texte):
        self.texte, self.dernier, self.montre = texte, 0, False
        self.debut = self.quand = time.monotonic()

    def montrer(self, fait, total):
        pourcent, maintenant = int(100 * fait / max(total, 1)), time.monotonic()
        attente = 600 if self.montre else 60
        if pourcent >= 100 or (pourcent < self.dernier + 5 and maintenant - self.quand < attente):
            return
        self.montre = True
        self.dernier, self.quand = pourcent, maintenant
        reste = (maintenant - self.debut) * (total - fait) / max(fait, 1)
        temps = f', encore environ {duree_simple(reste)}' if maintenant - self.debut >= 60 else ''
        print(f'⏳ {self.texte} : {pourcent} %{temps}', flush=True)


def duree_simple(secondes):
    return f'{round(secondes / 3600)} h' if secondes > 5400 else f'{max(1, round(secondes / 60))} min'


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
        try:
            prendre_images(racine)
        except OSError as e:        # une image illisible n'empêche pas de prendre les chansons
            print(f'⚠ Je n\'ai pas pu lire tes images de « {SOLO} » et « {REBASSED} » ({e.strerror}).', flush=True)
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
    retirer = 'laisse la clé branchée, je vais la remplir après' if CLE_DEMANDEE.exists() else 'tu peux retirer la clé'
    print(f'✔ Copie finie, {retirer} : {texte}.{suite}', flush=True)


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


def mettre_de_cote(liste, ancienne, chemin):
    """Range l'ancienne version à part, sans l'effacer. Sans nom d'artiste, la nouvelle prend sa place exacte."""
    vieux, origine = Path(os.fsdecode(ancienne['chemin'])), liste.origine(ancienne)
    a_cote = REMPLACEES / f'{ancienne["id"]}-{datetime.datetime.now():%Y%m%d%H%M%S} {vieux.name}'
    os.replace(MUSIQUE / vieux, a_cote)
    liste.oublier_regroupee(ancienne['id'])
    return origine.with_suffix(chemin.suffix) if chemin.parts[0] == A_TRIER else chemin


def ranger(liste, relatif, temp, infos):
    """Range une chanson copiée. Donne (ce qui s'est passé, son numéro, son chemin)."""
    if not infos:
        temp.unlink()
        return 'illisible', None, None
    ancienne = liste.trouver(infos, relatif)
    if ancienne and not meilleure(infos, ancienne):
        temp.unlink()
        chemin = os.fsdecode(ancienne['chemin'])
        if ancienne['nom'] != NOM_COMPLET and etat_nom(infos['tags']) == NOM_COMPLET and place() > ancienne['taille'] \
                and not contredit_tags(tags_du_fichier(MUSIQUE / chemin), infos['tags']):
            nom = {k: infos['tags'][k] for k in ('artist', 'title', 'album') if k in infos['tags']}
            chemin = renommer(liste, ancienne, nom, infos['tags'], 'tri-')      # le doublon, lui, avait le bon nom
        return 'deja', ancienne['id'], chemin

    base, extension = os.path.splitext(os.path.basename(relatif))
    extension = '.wav' if extension.lower() == '.waz' else extension.lower()
    nom_connu = etat_nom(infos['tags'])
    tags = infos['tags'] if est_nommee(infos['tags']) else {**infos['tags'], **deviner(base)}
    with tempfile.TemporaryDirectory(dir=IMPORT, prefix='tri-') as dossier:
        pret, infos, extension = convertir(temp, infos, tags, extension, dossier)
        chemin = ou_ranger(tags, base, extension)
        quoi = 'abimee' if infos['abimee'] else 'nouvelle'
        if ancienne:
            quoi = 'meilleure'
            if chemin.parts[0] == A_TRIER:
                nom_connu = ancienne['nom']
            chemin = mettre_de_cote(liste, ancienne, chemin)
        chemin = place_libre(chemin)
        (MUSIQUE / chemin).parent.mkdir(parents=True, exist_ok=True)
        os.replace(pret, MUSIQUE / chemin)
    return quoi, liste.noter(str(chemin), infos, ancienne['id'] if ancienne else None, nom_connu), str(chemin)


MOTS = {'nouvelle': '✔ nouvelle', 'meilleure': '⬆ meilleure qualité', 'abimee': '⚠ gardée, mais un peu abîmée', 'deja': '＝ déjà là',
        'illisible': '❌ illisible'}


def regarder(fichier, connus):
    """Donne (la somme de contrôle du fichier, ce qu'on en sait). Une copie exacte d'un fichier déjà trié n'est pas écoutée."""
    h = hashlib.blake2b(digest_size=20)
    with open(fichier, 'rb') as f:
        while bloc := f.read(MO):
            h.update(bloc)
    return h.digest(), None if h.digest() in connus else analyser(fichier)


def trier_une(liste, ligne, temp, copie_de, infos):
    """Donne (ce qui s'est passé, le numéro de la chanson ou None)."""
    relatif = os.fsdecode(ligne['chemin'])
    copie = liste.chanson(copie_de) if copie_de else None
    if copie and (MUSIQUE / os.fsdecode(copie['chemin'])).exists():
        temp.unlink()
        quoi, numero, chemin = 'deja', copie['id'], os.fsdecode(copie['chemin'])
    else:
        infos = infos or analyser(temp)
        if not infos:
            time.sleep(1)       # si c'est la tour qui arrête le tri, le signal arrive avant que le fichier soit jugé illisible
        with verrou('musique'):
            quoi, numero, chemin = ranger(liste, relatif, temp, infos)
    liste.noter_vue(ligne, numero)
    horodater(DETAILS, f'{MOTS[quoi]} : {relatif}' + (f'  →  {chemin}' if chemin else ''))
    return quoi, numero


def trier():
    preparer()
    nettoyer('tri')
    liste = Liste()
    with verrou('musique'):
        liste.mettre_a_jour()
    compte, connus = dict.fromkeys(MOTS, 0), liste.fichiers_connus()
    avancement = Avancement('Tri')
    ouvriers = os.cpu_count() or 1
    with concurrent.futures.ThreadPoolExecutor(ouvriers) as equipe:
        while True:
            lignes, reste = liste.en_attente(ouvriers * 8)      # une autre clé peut en ajouter pendant ce temps
            if not lignes:
                break
            fichiers = [ATTENTE / str(ligne['id']) for ligne in lignes]
            for ligne, temp, (somme, infos) in zip(lignes, fichiers, equipe.map(lambda f: regarder(f, connus), fichiers)):
                quoi, numero = trier_une(liste, ligne, temp, connus.get(somme), infos)
                if numero:
                    connus[somme] = numero
                    liste.noter_fichier(somme, numero)
                compte[quoi] += 1
                reste -= 1
                fait = sum(compte.values())
                avancement.montrer(fait, fait + reste)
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


def groupe_gagnant(resultats, duree):
    """Donne (les enregistrements qui ont le même artiste et le même titre, vrai si c'est très sûr), ou (None, False)."""
    groupes, score = {}, {}
    for resultat in resultats:
        for e in resultat.get('recordings') or []:
            artiste = artiste_de(e)
            if resultat.get('score', 0) >= SCORE_MIN and artiste and e.get('title') and abs((e.get('duration') or duree) - duree) <= 10:
                cle = simple(artiste), simple_titre(e['title'])
                groupes.setdefault(cle, []).append(e)
                score[cle] = max(score.get(cle, 0), resultat['score'])
    if not groupes:
        return None, False
    poids = {g: sum(e.get('sources') or 1 for e in es) for g, es in groupes.items()}
    gagnant = max(poids, key=poids.get)
    accord = poids[gagnant] / sum(poids.values())
    if accord < ACCORD_MIN:
        return None, False
    return groupes[gagnant], score[gagnant] >= SCORE_FORT and accord >= ACCORD_FORT and poids[gagnant] >= SOURCES_FORT


def contredit(dit, trouve):
    dit, trouve = simple(dit), simple(trouve)
    return bool(dit) and dit not in trouve and trouve not in dit and difflib.SequenceMatcher(None, dit, trouve).ratio() < 0.6


def contredit_tags(connu, nom):
    return any(contredit(connu.get(champ, ''), nom[champ]) for champ in ('artist', 'title'))


def choisir(resultats, duree, connu, tout=False):
    """Le nom de la chanson, ou None s'il y a un doute. « connu » : ce que les tags ou le nom du fichier disaient déjà."""
    enregistrements, tres_sur = groupe_gagnant(resultats, duree)
    if not enregistrements:
        return None
    principal = max(enregistrements, key=lambda e: e.get('sources') or 1)
    nom = {'artist': propre(artiste_de(principal)), 'title': propre(principal['title'])}
    for champ, trouve in nom.items():
        if contredit(connu.get(champ, ''), trouve) and not (tres_sur and (tout or douteux(connu[champ]))):
            return None         # le fichier dit autre chose : on ne tranche pas
    album = connu.get('album') or seul_album(enregistrements)
    return {**nom, 'album': propre(album)} if album else nom


def etiquettes(fichier):
    """Donne (le fichier ouvert par mutagen ou None, {notre champ : son nom dans ce format}). Le WAV, l'AIFF et l'AAC n'en ont pas."""
    import mutagen      # seulement ici : le reste marche sans lui
    champs = {'artist': 'artist', 'title': 'title', 'album': 'album', 'track': 'tracknumber', 'album_artist': 'albumartist', 'disc': 'discnumber',
              'mb_album': 'musicbrainz_albumid', 'mb_artiste': 'musicbrainz_albumartistid', 'mb_groupe': 'musicbrainz_releasegroupid'}
    try:
        f = mutagen.File(fichier, easy=True)
    except mutagen.MutagenError:
        return None, champs
    sorte = type(f).__name__
    if sorte in ('NoneType', 'AIFF', 'WAVE', 'AAC'):
        return None, champs
    if sorte == 'ASF':
        champs = {'artist': 'Author', 'title': 'Title', 'album': 'WM/AlbumTitle', 'track': 'WM/TrackNumber', 'album_artist': 'WM/AlbumArtist',
                  'disc': 'WM/PartOfSet', 'mb_album': 'MusicBrainz/Album Id', 'mb_artiste': 'MusicBrainz/Album Artist Id',
                  'mb_groupe': 'MusicBrainz/Release Group Id'}
    elif sorte in ('MonkeysAudio', 'WavPack'):
        champs.update(track='Track', album_artist='Album Artist', disc='Disc')
    return f, champs


def artistes_en_trop(fichier, enlever=False):
    """Certains logiciels écrivent l'artiste de l'album une deuxième fois, sous un autre nom, et Jellyfin peut lire les deux.
    Donne ceux qui sont en trop, et les enlève si on le demande."""
    import mutagen
    from mutagen.apev2 import APEv2
    f = ouvrir_tags(fichier)
    sorte, trouves = type(f).__name__, []
    if sorte == 'MP3':
        try:
            ape = APEv2(fichier)
        except mutagen.MutagenError:
            ape = {}
        for cle in [c for c in ape if c.casefold() in ARTISTE_ALBUM]:
            trouves.append(str(ape[cle]))
            if enlever:
                del ape[cle]
                ape.save()
    if f is None or f.tags is None:
        return trouves
    if sorte == 'MP3':
        cles = [c for c in f.tags if c.startswith('TXXX:') and c.split(':')[1].casefold() in ARTISTE_ALBUM]
    elif sorte in ('FLAC', 'OggVorbis', 'OggOpus'):
        cles = [c for c in set(f.tags.keys()) if c.casefold() in ARTISTE_ALBUM - {'albumartist'}]
    else:
        cles = []
    for cle in cles:
        trouves.append(str(f[cle].text[0] if sorte == 'MP3' else f[cle][0]))
        if enlever:
            del f[cle]
    if cles and enlever:
        f.save()
    return trouves


def ecrire_tags(fichier, nom):
    """Met le nom dans la chanson, sans toucher au son. Une valeur None enlève le champ."""
    import mutagen
    f, champs = etiquettes(fichier)
    if f is None:
        return
    if f.tags is None:
        f.add_tags()
    for champ, valeur in nom.items():
        cle = champs[champ]
        if valeur is not None:
            f[cle] = valeur if isinstance(valeur, list) else [valeur]
        elif cle in f:
            del f[cle]
    try:
        f.save()
        if 'album_artist' in nom:
            artistes_en_trop(fichier, enlever=True)
    except (OSError, ValueError, mutagen.MutagenError) as e:        # le nom du fichier change quand même
        print(f'nom pas écrit dans la chanson ({type(e).__name__})', file=sys.stderr)


def renommer(liste, chanson, nom, tags, debut='nom-', vers=None, etat=NOM_COMPLET, regrouper=False):
    """Écrit le nom dans une copie, puis elle prend sa place dans le bon dossier, ou à « vers ».
    Une chanson regroupée dans « Solo » reprend d'abord ses propres étiquettes, sauf si « regrouper » est vrai."""
    vieux, origine = Path(os.fsdecode(chanson['chemin'])), liste.origine(chanson)
    if not regrouper:
        nom = {**liste.regroupee(chanson)[1], **nom}
    with tempfile.TemporaryDirectory(dir=IMPORT, prefix=debut) as dossier:
        copie = Path(dossier, 'copie' + vieux.suffix)
        shutil.copyfile(MUSIQUE / vieux, copie)
        ecrire_tags(copie, nom)
        chemin = vers or ou_ranger({**tags, **{k: v for k, v in nom.items() if isinstance(v, str)}}, origine.stem, vieux.suffix)
        if chemin != vieux:
            chemin = place_libre(chemin)
        (MUSIQUE / chemin).parent.mkdir(parents=True, exist_ok=True)
        os.replace(copie, MUSIQUE / vieux)      # sur place, puis on déplace : une panne ne laisse jamais deux copies
    if chemin != vieux:
        os.rename(MUSIQUE / vieux, MUSIQUE / chemin)
        enlever_vide((MUSIQUE / vieux).parent)
    liste.deplacer(chanson, str(chemin), etat)
    if not regrouper:
        liste.oublier_regroupee(chanson['id'])
    horodater(DETAILS, f'🏷 nom changé : {vieux}  →  {chemin}')
    return str(chemin)


def enlever_vide(dossier):
    """Un dossier d'album ou d'artiste qui n'a plus de chansons s'en va, avec la pochette ou la fiche que j'y avais mise."""
    while dossier != MUSIQUE and MUSIQUE in dossier.parents:
        if any(not (f.is_file() and f.name in ('cover.jpg', 'cover.png', 'album.nfo')) for f in dossier.iterdir()):
            return
        for f in dossier.iterdir():
            if f.suffix == '.nfo':
                f.unlink()
                continue
            gardee = IMAGES_GARDEES / f.relative_to(MUSIQUE)        # les chansons peuvent revenir dans le même dossier
            gardee.parent.mkdir(parents=True, exist_ok=True)
            os.replace(f, gardee)
        dossier.rmdir()
        dossier = dossier.parent


def rendre_images():
    """Un dossier vidé puis rempli de nouveau, parce que toutes ses chansons ont changé de nom, retrouve son image."""
    for gardee in sorted(IMAGES_GARDEES.rglob('cover.*')):
        dossier = MUSIQUE / gardee.relative_to(IMAGES_GARDEES).parent
        if dossier.is_dir() and not any(dossier.glob('cover.*')):
            os.replace(gardee, dossier / gardee.name)
    shutil.rmtree(IMAGES_GARDEES, ignore_errors=True)


def tags_du_fichier(fichier):
    r = ffmpeg('ffprobe', '-of', 'json', '-show_entries', 'format_tags:stream_tags', *entree(fichier))
    if r is None or r.returncode:
        return {}
    infos = json.loads(r.stdout)
    tags = {}
    for source in [*(s.get('tags') for s in infos.get('streams', [])), infos.get('format', {}).get('tags')]:
        tags.update({k.lower(): propre(v).strip() for k, v in (source or {}).items()})
    return vrais_tags(tags)


def lire_en_place(liste, numero):
    """Donne (la chanson, ses tags) sans faire attendre le rangement, qui peut la déplacer juste à ce moment. (None, {}) si elle est partie."""
    for _ in range(10):
        chanson = liste.chanson(numero)
        if not chanson:
            break
        tags = liste.tags(chanson)
        apres = liste.chanson(numero)
        if apres and apres['chemin'] == chanson['chemin'] and (MUSIQUE / os.fsdecode(chanson['chemin'])).exists():
            return apres, tags
        time.sleep(0.5)
    return None, {}


def proposer(liste, chanson, cles, tout):
    """Compare le son, et note le nouveau nom dans la liste. Le fichier ne change pas. Vrai s'il y a quelque chose à changer."""
    resultats, duree = demander(cles, chanson)
    chanson, tags = lire_en_place(liste, chanson['id'])
    if not chanson:
        return False
    devine = deviner(liste.origine(chanson).stem) or deviner(Path(os.fsdecode(chanson['chemin'])).stem)
    nom = choisir(resultats, duree, {**devine, **tags}, tout)
    if nom and est_nommee(tags) and not contredit_tags(tags, nom):
        # Le son confirme le nom : il reste écrit comme avant, on ajoute seulement l'album s'il manquait
        nom = {**nom, 'artist': tags['artist'], 'title': tags['title']} if nom.get('album') and not tags.get('album') else None
    with liste.base:
        if nom:
            liste.base.execute('INSERT OR REPLACE INTO propositions (chanson, nom) VALUES (?,?)', (chanson['id'], json.dumps(nom)))
        else:
            liste.base.execute('UPDATE chansons SET nom=? WHERE id=?', (NOM_COMPARE, chanson['id']))
    return bool(nom)


def a_reconnaitre(liste, tout=False):
    etats = (NOM_INCOMPLET, NOM_COMPLET if tout else NOM_INCOMPLET)
    return [r['id'] for r in liste.base.execute("SELECT id, chemin FROM chansons WHERE nom IN (?, ?) AND acoustid != '' "
                                                'AND id NOT IN (SELECT chanson FROM propositions) ORDER BY chemin', etats).fetchall()
            if not REBASSEE.search(liste.noms_connus(r))]       # au son, elles passeraient pour l'originale


def reconnaitre(tout=''):
    preparer()
    liste = Liste()
    numeros = a_reconnaitre(liste, tout == 'tout')
    cles = json.loads(CLES_ACOUSTID.read_text())
    print(f'👂 J\'écoute {pluriel(len(numeros), "chanson", "chansons")}. Aucun nom ne change pour l\'instant…', flush=True)
    avancement = Avancement('Reconnaissance')
    for i, numero in enumerate(numeros, 1):
        chanson = liste.chanson(numero)
        if chanson:
            proposer(liste, chanson, cles, tout == 'tout')
        avancement.montrer(i, len(numeros))
    combien = len(propositions(liste))
    if combien:
        print(f'✔ Écoute finie : {pluriel(combien, "nom à changer", "noms à changer")}. Pour voir la liste :  importer-musique liste-noms', flush=True)
    else:
        print('✔ Écoute finie : aucun nom à changer avec certitude.', flush=True)


def propositions(liste):
    """Les changements proposés pour les chansons encore là."""
    lignes = liste.base.execute('SELECT p.id AS numero, p.nom AS nouveau, c.* FROM propositions p JOIN chansons c ON c.id = p.chanson '
                                'ORDER BY c.chemin').fetchall()
    return [r for r in lignes if (MUSIQUE / os.fsdecode(r['chemin'])).exists()]


# Les mots qui disent que ce n'est pas la même version de la chanson. Ceux d'une même famille se valent
VERSIONS = {mot: famille for famille, mots in {
    'remix': 'remix remixed rmx mix bootleg mashup techno remake', 'live': 'live concert', 'reprise': 'cover karaoke tribute reprise',
    'sans voix': 'instrumental', 'acoustique': 'acoustic acoustique unplugged stripped', 'orchestre': 'symphonique orchestral symphonic', 'megamix': 'megamix medley', 'vitesse': 'slowed nightcore sped',
    'longue': 'extended ext maxi', 'courte': 'edit radio', 'autre': 'demo dub acapella clean',
}.items() for mot in mots.split()}
# Les mots ajoutés par les sites de vidéos : ils ne disent rien de la chanson
MOTS_VIDES = set('official officiel officielle oficial video videoclip clip music audio lyrics lyric letra paroles hq hd full version original originale '
                 'feat ft featuring with and the by prod www com et de la le les el los y a'.split())
SANS_VERSION = re.compile(r'(original|official) (video )?(club )?mix|cover (audio|art|image)( version)?|video edit', re.IGNORECASE)
# Les mots des noms que les logiciels donnent à une chanson inconnue, comme « 01 Piste 01 »
MOTS_SANS_NOM = {'piste', 'track', 'audiotrack', 'audio', 'titre', 'sans', 'untitled', 'unknown', 'artist', 'inconnu', 'inconnue'}


def mots_du_nom(texte):
    return simple(re.sub(r"['’‘´`.]", '', texte).replace('$', 's')).split()


def mots_utiles(mots):
    return [m for m in mots if m not in MOTS_VIDES and m not in VERSIONS and not m.isdigit()] or mots


def se_retrouve(mot, mots):
    """Vrai si le mot est dans les autres, même mal écrit ou coupé en deux (« 50cent », « AC DC »)."""
    colles = {*mots, *(a + b for a, b in zip(mots, mots[1:])), *(a + b + c for a, b, c in zip(mots, mots[1:], mots[2:]))}
    return mot in colles or len(mot) >= 3 and any(len(c) >= 3 and difflib.SequenceMatcher(None, mot, c).ratio() >= 0.8 for c in colles)


def part_retrouvee(mots, ailleurs):
    return sum(se_retrouve(m, ailleurs) for m in mots) / max(len(mots), 1)


def autre_version(ancien, nouveau):
    """Vrai si un seul des deux noms parle d'un remix, d'un concert…, ou si ce n'est pas le même remix."""
    ancien, nouveau = SANS_VERSION.sub('', ancien), SANS_VERSION.sub('', nouveau)
    avant, apres = mots_du_nom(ancien), mots_du_nom(nouveau)
    if {VERSIONS[m] for m in avant if m in VERSIONS} != {VERSIONS[m] for m in apres if m in VERSIONS}:
        return True
    precisions = [mots_du_nom(p) for p in re.findall(r'[(\[]([^)\]]*)', ancien)]
    return any(not se_retrouve(m, apres) for p in precisions if set(p) & VERSIONS.keys() for m in p
               if m not in MOTS_VIDES and m not in VERSIONS and not m.isdigit())


def doute(ancien, artiste, titre):
    """Pourquoi ce changement n'est pas sûr, ou ''. « ancien » : le nom du fichier. Le site confond parfois une chanson avec une reprise du même titre."""
    ancien = re.sub(r' \(\d\)$', '', ancien)
    if FAUX_NOM.fullmatch(titre) or '[unknown]' in (artiste, titre):
        return 'le site ne connaît pas son vrai nom'
    if all(m.isdigit() or m in MOTS_SANS_NOM for m in mots_du_nom(ancien)):
        return ''           # « 01 Piste 01 » : on n'avait rien, le son est la seule information
    if autre_version(ancien, f'{artiste} - {titre}'):
        return 'ce n\'est peut-être pas la même version'
    avant, apres = mots_du_nom(ancien), mots_du_nom(f'{artiste} {titre}')
    if len(avant) == 1:
        return ''           # « asnosfbaosfd » : pour un seul mot, le site devait déjà être très sûr
    principal = mots_du_nom(sans_invite(artiste))
    debut, tiret, _ = ancien.partition(' - ')
    meme_artiste = se_retrouve(''.join(principal), avant) or part_retrouvee(mots_utiles(principal), avant) >= 0.5
    if part_retrouvee(mots_utiles(mots_du_nom(re.sub(r'[(\[].*', '', titre) or titre)), avant) < 0.6:
        return 'le titre est différent'
    perdus = [m for m in mots_utiles(avant) if not se_retrouve(m, apres)]
    if not meme_artiste and (tiret or perdus):
        return 'l\'artiste est différent'
    if tiret and not part_retrouvee(mots_utiles(mots_du_nom(debut)), apres) and not se_retrouve(''.join(principal), mots_du_nom(debut)):
        return 'l\'artiste est différent'
    invites = re.search(r'\b(?:feat|ft|featuring)\b\.? ([^)\]\[(]*)', ancien, re.IGNORECASE)
    if invites and part_retrouvee(mots_utiles(mots_du_nom(invites[1])), apres) < 0.5:
        return 'il perdrait un artiste invité'
    return ''


def raison_du_doute(r):
    nom = json.loads(r['nouveau'])
    return doute(Path(os.fsdecode(r['chemin'])).stem, nom['artist'], nom['title'])


def ligne_proposition(r):
    nom = json.loads(r['nouveau'])
    album = f'  (album : {nom["album"]})' if nom.get('album') else ''
    return f'{r["numero"]:>5}.  {propre(os.fsdecode(r["chemin"]))}\n        →  {propre(nom["artist"] + " - " + nom["title"] + album)}'


def ouvrir_noms():
    """Pour les commandes que la personne tape elle-même."""
    if os.getuid() == 0 or not os.access(MUSIQUE, os.W_OK):
        raise Refus(PAS_SUDO)
    preparer()
    return Liste()


def liste_noms(lesquels=''):
    if lesquels not in ('', 'douteux'):
        raise Refus('❌ Tape seulement :  importer-musique liste-noms')
    lignes = propositions(ouvrir_noms())
    if not lignes:
        print('Aucun nom à changer. Pour écouter les chansons :  importer-musique reconnaitre')
        return
    raisons = {r['numero']: raison_du_doute(r) for r in lignes}
    douteux = [r for r in lignes if raisons[r['numero']]]
    if lesquels:
        print('\n'.join(f'{ligne_proposition(r)}\n        ⚠ {raisons[r["numero"]]}' for r in douteux))
        print(f'\n{pluriel(len(douteux), "changement douteux", "changements douteux")}. Ces chansons gardent leur nom.')
        return
    surs = [r for r in lignes if not raisons[r['numero']]]
    print('\n'.join(map(ligne_proposition, surs)))
    print(f'\n{pluriel(len(surs), "nom à changer", "noms à changer")}. Rien n\'est fait pour l\'instant. Pour les changer :  importer-musique appliquer-noms')
    if douteux:
        print(f'J\'en ai écarté {len(douteux)} qui sont douteux, ils ne changeront pas. Pour les voir :  importer-musique liste-noms douteux')


def lire_etiquettes(fichier):
    """L'artiste, le titre et l'album écrits dans la chanson, tels quels, pour pouvoir les remettre."""
    f, champs = etiquettes(fichier)
    if f is None or f.tags is None:
        return dict.fromkeys(champs)
    lues = {champ: [str(v) for v in f[cle]] if cle in f else None for champ, cle in champs.items()}
    return {**lues, 'album_artist': lues['album_artist'] or artistes_en_trop(fichier)[:1] or None}


def chercher_pochettes():
    print('   Je cherche les pochettes des nouveaux albums (ton mot de passe peut être demandé).')
    subprocess.run(['sudo', 'systemctl', 'start', '--no-block', 'importer-musique-noms.service'], check=False)


def appliquer_noms():
    liste = ouvrir_noms()
    lignes = propositions(liste)
    if not lignes:
        raise Refus('Aucun nom à changer.')
    douteux = {r['numero'] for r in lignes if raison_du_doute(r)}
    if douteux:
        print(f'{pluriel(len(douteux), "changement douteux est écarté", "changements douteux sont écartés")} : ces chansons gardent leur nom.')
    refuses = douteux | set(map(int, re.findall(r'\d+', input('Les numéros à NE PAS changer, séparés par des espaces (ou juste Entrée) : '))))
    gardes = [r for r in lignes if r['numero'] not in refuses]
    if input(f'{pluriel(len(gardes), "nom va changer", "noms vont changer")}. Écris OUI pour continuer : ').strip().upper() != 'OUI':
        raise Refus(ANNULE)
    with liste.base:
        for r in lignes:
            if r['numero'] in refuses:
                liste.base.execute('UPDATE chansons SET nom=? WHERE id=?', (NOM_COMPARE, r['id']))
                liste.base.execute('DELETE FROM propositions WHERE id=?', (r['numero'],))
    NOMS_ACCEPTES.write_text(json.dumps([r['numero'] for r in gardes]))
    print('   La tour s\'en occupe, même si tu fermes le Terminal (ton mot de passe peut être demandé).')
    subprocess.run(['sudo', 'systemctl', 'restart', '--no-block', 'importer-musique-noms.service'], check=True)
    print('✔ C\'est parti. Tape « importer-musique » pour voir où c\'est rendu.\n'
          '  Quand ce sera fini, tu pourras revenir en arrière avec :  importer-musique annuler-noms')


def ecrire_noms_acceptes(liste):
    """Écrit les noms que la personne a acceptés. Si ça coupe, ça continue où c'était rendu."""
    try:
        acceptes = set(json.loads(NOMS_ACCEPTES.read_text()))
    except (OSError, ValueError):
        return
    numeros = [r['numero'] for r in propositions(liste) if r['numero'] in acceptes]
    faits, avancement = 0, Avancement('Nouveaux noms')
    print(f'🏷 {pluriel(len(numeros), "nom à écrire", "noms à écrire")}…', flush=True)
    for debut in range(0, len(numeros), LOT):
        lot = set(numeros[debut:debut + LOT])
        with verrou('musique'):
            lignes = [r for r in propositions(liste) if r['numero'] in lot and place() > r['taille']]
            for r in lignes:
                avant = {**lire_etiquettes(MUSIQUE / os.fsdecode(r['chemin'])), **liste.regroupee(r)[1]}
                with liste.base:
                    liste.base.execute('INSERT OR IGNORE INTO renommees VALUES (?,?,?)', (r['id'], os.fsencode(liste.origine(r)), json.dumps(avant)))
            liste.graver()
            for r in lignes:
                RATES.tenter(liste, r['id'], lambda c: renommer(liste, c, json.loads(c['nouveau']), liste.tags(c)), r)
                with liste.base:
                    liste.base.execute('DELETE FROM propositions WHERE id=?', (r['numero'],))
        faits += len(lignes)
        avancement.montrer(debut + len(lot), len(numeros))
    NOMS_ACCEPTES.unlink()
    print(f'✔ {pluriel(faits, "nom changé", "noms changés")}.', flush=True)


def annuler_noms():
    remettre_noms('renommees')


def annuler_corrections():
    remettre_noms('corrigees')


def remettre_noms(table):
    """Chaque chanson de cette liste reprend le nom et les étiquettes qu'elle avait avant."""
    liste = ouvrir_noms()
    lignes = liste.base.execute(f'SELECT c.*, r.chemin AS avant, r.tags AS etiquettes FROM {table} r JOIN chansons c ON c.id = r.chanson').fetchall()
    if not lignes:
        raise Refus('Aucun nom à remettre comme avant.')
    if input(f'{pluriel(len(lignes), "chanson reprend", "chansons reprennent")} leur ancien nom. Écris OUI pour continuer : ').strip().upper() != 'OUI':
        raise Refus(ANNULE)
    if table == 'corrigees':
        SANS_CORRECTIONS.touch()
    else:
        NOMS_ACCEPTES.unlink(missing_ok=True)
    avancement = Avancement('Anciens noms')
    for i, ligne in enumerate(lignes, 1):
        avancement.montrer(i, len(lignes))
        with verrou('musique'):
            r = {**dict(ligne), **dict(liste.chanson(ligne['id']))}
            if (MUSIQUE / os.fsdecode(r['chemin'])).exists():
                renommer(liste, r, json.loads(r['etiquettes']), {}, vers=Path(os.fsdecode(r['avant'])).with_suffix(Path(os.fsdecode(r['chemin'])).suffix))
            with liste.base:
                liste.base.execute(f'DELETE FROM {table} WHERE chanson=?', (r['id'],))
    regrouper_seules(liste)
    print('✔ Les anciens noms sont revenus.')


def demander_reconnaissance(tout=''):
    if tout not in ('', 'tout'):
        raise Refus('❌ Tape seulement :  importer-musique reconnaitre')
    liste = ouvrir_noms()
    # La recherche des pochettes peut rouler en même temps : la reconnaissance ne change aucun fichier
    if any(map(service_actif, ('importer-musique@*.service', 'importer-musique-tri.service', 'importer-musique-r*.service'))):
        raise Refus('❌ La tour travaille encore sur ta musique. Tape « importer-musique » pour voir où c\'est rendu, et recommence après.')
    combien = len(a_reconnaitre(liste, tout == 'tout'))
    if not combien:
        raise Refus('Aucune chanson à écouter. Pour voir la liste déjà prête :  importer-musique liste-noms')
    if not CLES_ACOUSTID.exists():
        connecter()
    print(f'👂 {pluriel(combien, "chanson", "chansons")} à écouter, environ {max(1, round(combien * 0.8 / 60))} min. Aucun nom ne va changer sans ton OUI.')
    service = 'importer-musique-reconnaitre-tout.service' if tout else 'importer-musique-reconnaitre.service'
    subprocess.run(['sudo', 'systemctl', 'start', '--no-block', service], check=True)
    print('✔ C\'est parti. Tape « importer-musique » pour voir où c\'est rendu.')


# ───────── 4. Se servir des dossiers de la clé ─────────

def dossier_d_origine(chemin):
    """Le dossier de la chanson sur la clé. « Album/CD 1 » compte pour « Album »."""
    dossier = Path(os.fsdecode(chemin)).parent
    if dossier.parts[:1] == (ARTISTES,):
        return Path()       # « Artistes/Queen » n'est pas un album
    return dossier.parent if DISQUE.fullmatch(dossier.name) else dossier


def le_plus_dit(votes, total=0):
    """Ce que presque tous les votes disent, à partir de deux votes. Sinon ''."""
    groupes = {}
    for v in filter(None, votes):
        groupes.setdefault(simple(v), []).append(v)
    gagnant = max(groupes.values(), key=len, default=[])
    assez = max(2, PART_ALBUM * max(total, sum(map(len, groupes.values()))))
    return max(gagnant, key=gagnant.count) if len(gagnant) >= assez else ''


def sans_invite(artiste):
    return re.split(r' \(?(?:feat|ft|featuring)\b|;', artiste, maxsplit=1, flags=re.IGNORECASE)[0].strip()


def album_du_dossier(dossier, chansons):
    """Ce que le dossier dit de ses chansons, ou None si ce n'est pas un album. « chansons » : [(nom sur la clé, tags)]."""
    nom = propre(ANNEE.sub('', dossier.name)).strip()
    if simple(nom) in PAS_ALBUM or FAUX_NOM.fullmatch(nom) or not simple(nom):
        return None
    numerotees = sum(bool(PISTE.match(n)) for n, _ in chansons) >= PART_ALBUM * len(chansons)
    dit = le_plus_dit(t.get('album') for _, t in chansons)
    en_desordre = dossier.parts[0] == DESORDRE
    range_par_la_personne = not en_desordre and (ANNEE.search(dossier.name) or (numerotees and len(chansons) >= 3))
    if not range_par_la_personne and (not dit or simple(nom_album(dit)) != simple(nom_album(nom))):
        return None
    artiste = le_plus_dit(sans_invite(t.get('album_artist') or t.get('artist') or '') for _, t in chansons) \
        or le_plus_dit((deviner(n).get('artist') for n, _ in chansons), len(chansons))
    debut, _, fin = nom.partition(' - ')
    if fin and artiste and simple(debut) == simple(artiste):
        nom = fin.strip()
    tirets = len(chansons) >= 3 and all(' ' not in n and n == n.lower() for n, _ in chansons) and any(n.count('-') >= 2 for n, _ in chansons)
    return {'album': dit or nom, 'artist': artiste, 'numerotees': numerotees, 'tirets': tirets}


def nom_dans_album(album, nom, tags):
    """Seulement ce qui manque à la chanson. « 01 - Angel » dans un album donne la piste 1 et le titre « Angel »."""
    texte = ' '.join(nom.replace('_', ' ').split())
    piste = PISTE.match(texte) if album['numerotees'] else None
    titre = texte[piste.end():] if piste else texte
    debut, _, fin = titre.partition(' - ')
    if fin and album['artist'] and simple(debut) == simple(album['artist']):
        titre = fin.strip()
    if album['tirets']:     # « are-you-in-love » devient « Are You In Love »
        titre = ' '.join(mot[:1].upper() + mot[1:] for mot in titre.split('-') if mot)
    trouve = vrais_tags({'artist': album['artist'], 'title': titre, 'album': album['album'], 'track': piste.group(1) if piste else ''})
    return {k: v for k, v in trouve.items() if v and not tags.get(k)}


class Dossiers:
    """Les dossiers de la clé, d'après ce qui a été noté pendant la copie : pas besoin de la clé."""
    def __init__(self, liste):
        self.liste, self.contenu, self.origines, self.tags, self.albums = liste, {}, {}, {}, {}
        self.etats = {}
        self.dates = {r['id']: r['date'] for r in liste.base.execute('SELECT id, date FROM chansons')}
        for r in liste.base.execute('SELECT v.cle, v.chemin, c.id FROM vues v JOIN chansons c ON c.id = v.chanson ORDER BY v.chemin'):
            dossier = dossier_d_origine(r['chemin'])
            if dossier.parts:
                nom = propre(Path(os.fsdecode(r['chemin'])).stem)
                self.contenu.setdefault((r['cle'], dossier), []).append((nom, r['id']))
                self.origines.setdefault(r['id'], []).append(((r['cle'], dossier), nom))

    def tags_de(self, numero):
        if numero not in self.tags:
            self.tags[numero] = self.liste.tags(self.liste.chanson(numero))
        return self.tags[numero]

    def album(self, endroit):
        if endroit not in self.albums:
            utile = simple(ANNEE.sub('', endroit[1].name)) not in PAS_ALBUM      # sinon, inutile de lire toutes ses chansons
            self.albums[endroit] = album_du_dossier(endroit[1], [(nom, self.tags_de(i)) for nom, i in self.contenu[endroit]]) if utile else None
        return self.albums[endroit]

    def de(self, numero):
        """Donne (l'album, le nom de la chanson sur la clé), ou None. Un album dont on connaît l'artiste passe en premier."""
        trouves = [(self.album(endroit), nom) for endroit, nom in self.origines.get(numero, [])]
        return max((t for t in trouves if t[0]), key=lambda t: bool(t[0]['artist']), default=None)

    def etat(self, numero):
        """Change dès qu'une chanson de ses dossiers est ajoutée, enlevée ou modifiée. Vient de la liste, sans ouvrir de fichier."""
        voisines = [self.etat_dossier(endroit) for endroit, _ in self.origines.get(numero, [])]
        return hashlib.sha256(repr((numero, self.dates.get(numero), voisines)).encode()).hexdigest()

    def etat_dossier(self, endroit):
        if endroit not in self.etats:
            contenu = [(nom, i, self.dates.get(i)) for nom, i in self.contenu[endroit]]
            self.etats[endroit] = hashlib.sha256(repr((str(endroit), contenu)).encode('utf-8', 'surrogateescape')).hexdigest()
        return self.etats[endroit]


def classer_une(liste, chanson, dossiers):
    """Vrai si la chanson a été rangée avec son album."""
    trouve = dossiers.de(chanson['id'])
    fichier = MUSIQUE / os.fsdecode(chanson['chemin'])
    if not trouve or not fichier.is_file() or place() < chanson['taille']:
        return False
    album, nom_cle = trouve
    tags = liste.tags(chanson)      # relus ici : une autre commande a pu les changer depuis
    if tags.get('album') and simple(tags['album']) != simple(album['album']):
        return False        # la chanson dit autre chose que son dossier
    nom = nom_dans_album(album, nom_cle, tags)
    if not nom:
        return False
    complet = {**tags, **nom}
    if album['artist'] and not complet.get('album_artist'):
        complet['album_artist'] = album['artist']       # « Artiste feat. Invité » reste avec son album
    renommer(liste, chanson, nom, complet, etat=etat_nom(complet) or chanson['nom'])
    return True


def ranger_rebassee(liste, chanson, nom_cle):
    """La met dans « Rebassed » avec son nom de la clé, et ses Hz dans le titre."""
    fichier = MUSIQUE / os.fsdecode(chanson['chemin'])
    vers = Path(REBASSED, nom_de_fichier(nom_cle) + fichier.suffix)
    if not fichier.is_file() or place() < chanson['taille']:
        return False
    tags = liste.tags(chanson)
    nom = {k: v for k, v in deviner(nom_cle).items() if not tags.get(k)}
    titre, hz = nom.get('title') or tags.get('title') or nom_cle, HZ.search(nom_cle)
    if hz and not HZ.search(titre):
        titre = f'{titre} ({hz[1]}-{hz[2]} Hz)'
    if titre != tags.get('title'):
        nom['title'] = titre
    renommer(liste, chanson, nom, tags, vers=vers)
    return True


def ranger_rebassees(liste):
    lignes = liste.base.execute('SELECT v.chemin AS cle, c.id, c.chemin FROM vues v JOIN chansons c ON c.id = v.chanson ORDER BY v.chemin').fetchall()
    a_faire = {r['id']: Path(os.fsdecode(r['cle'])).stem for r in lignes
               if REBASSEE.search(os.fsdecode(r['cle'])) and not r['chemin'].startswith(os.fsencode(REBASSED + '/'))}
    faites = 0
    for numero, nom_cle in a_faire.items():
        with verrou('musique'):
            chanson = liste.chanson(numero)
            faites += bool(chanson and RATES.tenter(liste, numero, ranger_rebassee, liste, chanson, propre(nom_cle)))
    if faites:
        print(f'🔊 {pluriel(faites, "version rebassée rangée", "versions rebassées rangées")} dans « {REBASSED} ».', flush=True)


def lire_dossiers_lus():
    try:
        return json.loads(DOSSIERS_LUS.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def noter_json(fichier, contenu):
    temp = IMPORT / f'nom-{fichier.stem}'
    temp.write_text(json.dumps(contenu, ensure_ascii=False), encoding='utf-8')
    os.replace(temp, fichier)


def classer_par_dossiers(liste):
    """Une chanson à qui il manque un nom, mais bien rangée sur la clé, prend l'album de son dossier."""
    numeros = [r['id'] for r in liste.base.execute('SELECT id FROM chansons WHERE nom != ? ORDER BY chemin', (NOM_COMPLET,))]
    if not numeros:
        return
    dossiers, classees, avancement = Dossiers(liste), 0, Avancement('Lecture des dossiers de ta clé')
    lus = lire_dossiers_lus()
    etats = {n: dossiers.etat(n) for n in numeros}
    numeros = [n for n in numeros if lus.get(str(n)) != etats[n]]      # avec quelques nouvelles chansons, on ne relit pas toutes les autres
    for i, numero in enumerate(numeros):
        avancement.montrer(i, len(numeros))
        with verrou('musique'):
            chanson = liste.chanson(numero)
            faite = RATES.tenter(liste, numero, classer_une, liste, chanson, dossiers) if chanson and chanson['nom'] != NOM_COMPLET else None
        classees += bool(faite)
        if faite is False and place() >= chanson['taille']:
            lus[str(numero)] = etats[numero]
    noter_json(DOSSIERS_LUS, lus)
    if classees:
        print(f'📁 {pluriel(classees, "chanson classée", "chansons classées")} d\'après les dossiers de ta clé.', flush=True)


def sans_numero(nom):
    """« 01 - Angel » devient « Angel »."""
    return re.sub(r'^\d{1,3} ?[-._)] ?', '', nom)


def nom_a_corriger(chemin, artiste):
    """L'album d'une chanson de « À trier » ou de cet artiste, ou le titre d'une chanson seule de « À trier ». Sinon ''."""
    if len(chemin.parts) == 3 and (chemin.parts[0] == A_TRIER or simple(chemin.parts[0]) == simple(artiste)):
        return chemin.parts[1]
    return sans_numero(chemin.stem) if len(chemin.parts) == 2 and chemin.parts[0] == A_TRIER else ''


def corriger_une(liste, chanson, quoi, artiste):
    """L'artiste et l'album s'écrivent comme la personne les a tapés, avec les mêmes majuscules."""
    chemin = liste.origine(chanson)
    tags = liste.tags(chanson)
    nom = {k: v for k, v in (('artist', artiste), ('title', sans_numero(chemin.stem))) if not tags.get(k)}
    vers = None
    if len(chemin.parts) == 3:
        nom['album'] = quoi
        voulu = ou_ranger({'album_artist': artiste, **tags, **nom}, chemin.stem, chemin.suffix)
        vers = voulu.parent.with_name(nom_de_fichier(quoi)) / voulu.name      # même si le dossier existe déjà sans majuscules
    complet = {'album_artist': artiste, **tags, **nom}
    renommer(liste, chanson, nom, complet, vers=vers, etat=etat_nom(complet))


def donner_artiste(quoi='', artiste=''):
    """La personne dit de qui est un album ou une chanson de « À trier »."""
    quoi, artiste = propre(quoi).strip(), propre(artiste).strip()
    if not simple(quoi) or not simple(artiste):
        raise Refus('❌ Écris l\'album ou le titre, puis l\'artiste, entre guillemets :  importer-musique artiste "Album" "Artiste"')
    liste = ouvrir_noms()
    classer_par_dossiers(liste)
    faites = 0
    with verrou('musique'):
        for r in liste.base.execute('SELECT * FROM chansons ORDER BY chemin').fetchall():
            if simple(nom_a_corriger(liste.origine(r), artiste)) != simple(quoi) or not (MUSIQUE / os.fsdecode(r['chemin'])).is_file() or place() < r['taille']:
                continue
            corriger_une(liste, r, quoi, artiste)
            faites += 1
    if not faites:
        if liste.base.execute('SELECT 1 FROM chansons WHERE taille = -1').fetchone():
            raise Refus('❌ La tour doit d\'abord relire ta musique, ça prend quelques minutes. Tape :  sudo systemctl start importer-musique-tri.service')
        raise Refus(f'Je ne trouve pas « {quoi} » dans les chansons sans artiste.')
    regrouper_seules(liste)
    print(f'✔ {pluriel(faites, "chanson rangée", "chansons rangées")} avec {artiste}.')
    chercher_pochettes()


# ───────── 5. Regrouper : les albums ensemble, et les chansons seules dans « Solo », comme sur la clé ─────────

def dossiers_de_la_personne(liste):
    """Les chansons de chaque dossier d'album que la personne a fait sur une clé."""
    dossiers = {}
    for r in liste.base.execute('SELECT cle, chemin, chanson FROM vues WHERE chanson != 0'):
        dossier = dossier_d_origine(r['chemin'])
        if dossier.parts and dossier.parts[0] != DESORDRE and simple(dossier.name) not in PAS_ALBUM:
            dossiers.setdefault((r['cle'], dossier), set()).add(r['chanson'])
    return dossiers.values()


def cle_artiste(artiste):
    """La même clé pour « 50 Cent » et « 50cent », « The Beatles » et « Beatles »."""
    return re.sub(r'^the (?=.)', '', simple(artiste.replace('&', ' and '))).replace(' ', '')


def cle_album(album):
    """« Album (Deluxe Edition) » et « Album CD2 » sont le même album que « Album », mais le volume 2 n'est pas le volume 1."""
    album = FIN_DISQUE.sub('', album)
    return simple(nom_album(album)), tuple(re.findall(r'(?:vol|volume) ?(\d+)', simple(album)))


def variantes(noms, cle):
    """{clé : les noms qui ont cette clé}. « noms » : {nom : ses chansons}, le nom qui en a le plus vient en premier."""
    pareils = {}
    for nom in sorted(noms, key=lambda n: (-len(noms[n]), n)):
        pareils.setdefault(cle(nom), []).append(nom)
    return pareils


def meme_album(lignes):
    """Sépare les chansons d'un album écrit de plusieurs façons. Une ou deux chansons vont avec le reste, mais deux vrais albums restent séparés."""
    ecritures = {}
    for ligne in lignes:
        ecritures.setdefault(simple(FIN_DISQUE.sub('', ligne[2])), []).append(ligne)
    principal, *autres = sorted(ecritures, key=lambda e: (-len(ecritures[e]), e))
    ensemble = ecritures[principal] + [ligne for e in autres if len(ecritures[e]) <= PETIT for ligne in ecritures[e]]
    return [ensemble, *(ecritures[e] for e in autres if len(ecritures[e]) > PETIT)]


def reunir(groupes, ensembles):
    """Réunit les chansons d'un même album écrites sous plusieurs artistes. « groupes » : {artiste : numéros}, pour un seul nom d'album."""
    def deplacer(numeros, artiste):
        for g in groupes.values():
            g -= numeros
        groupes.setdefault(artiste, set()).update(numeros)

    for meme in variantes(groupes, cle_artiste).values():       # « LOFT » et « Loft », « The Beatles » et « Beatles »
        for autre in meme[1:]:
            deplacer(set(groupes[autre]), meme[0])
    for artiste in sorted(groupes):         # « Drake & Rihanna » va avec « Drake », s'il a déjà des chansons dans cet album
        premier = COLLABORATION.split(artiste, maxsplit=1)[0]
        chef = next((a for a in sorted(groupes) if a != artiste and groupes[a] and cle_artiste(a) == cle_artiste(premier)), None)
        if groupes[artiste] and chef:
            deplacer(set(groupes[artiste]), chef)
    for artiste in sorted(groupes):         # « Artiste feat. Invité » va avec « Artiste »
        principal = sans_invite(artiste)
        if principal != artiste and simple(principal):
            autre = next((a for a in groupes if a != artiste and simple(sans_invite(a)) == simple(principal)), None)
            if autre:
                deplacer(set(groupes[artiste]), next((a for a in groupes if simple(a) == simple(principal)), principal))
    for ensemble in ensembles:              # la personne les a mises dans le même dossier
        touches = {a: g & ensemble for a, g in groupes.items() if g & ensemble}
        if len(touches) > 1:
            tout, premier = set().union(*touches.values()), max(sorted(touches), key=lambda a: len(touches[a]))
            deplacer(tout, premier if 2 * len(touches[premier]) > len(tout) else VARIES)
    return {a: g for a, g in groupes.items() if g}


def compiler(groupes):
    """Beaucoup d'artistes avec une ou deux chansons chacun : c'est une compilation, elle reste ensemble."""
    varies = next((a for a in sorted(groupes) if simple(a) in NOMS_VARIES), None)
    if len(groupes) >= 3 and sum(map(len, groupes.values())) <= 2 * len(groupes):
        return {varies or VARIES: set().union(*groupes.values())}
    if varies:
        seules = [a for a, g in groupes.items() if len(g) == 1 and a != varies]
        groupes[varies] = groupes[varies].union(*(groupes.pop(a) for a in seules))
    return groupes


def par_artiste(lignes, ensembles):
    """{artiste : numéros de ses chansons}, pour les chansons d'un seul nom d'album."""
    groupes = {}
    for numero, artiste, _ in lignes:
        groupes.setdefault(artiste, set()).add(numero)
    if lignes[0][1] != A_TRIER and len(groupes) > 1:
        groupes = reunir(groupes, [e for e in ensembles if len(e & {n for n, _, _ in lignes}) > 1])
        if not ALBUM_BANAL.fullmatch(cle_album(lignes[0][2])[0]):
            groupes = compiler(groupes)
    return groupes


class DossierArtiste(tuple):
    """(dossier de l'artiste, dossier de ses chansons seules). « nom » : l'artiste, comme il s'écrit dans les chansons."""
    nom = ''


def duo_connu(artiste, bons):
    """Le début de « Wisin & Yandel, Akon » qui est un artiste connu, avec son « & ». Sinon ''."""
    mots = list(re.finditer(r'\S+', artiste))
    for n in range(len(mots) - 1, 0, -1):
        debut = artiste[:mots[n - 1].end()].rstrip(',;')
        if cle_artiste(debut) in bons and AJOUT.match(artiste[len(debut):]):
            return debut
    return ''


def chef_de_file(artiste):
    """« Daddy Yankee y Nicky Jam » donne « Daddy Yankee »."""
    return AVEC_UN_AUTRE.split(sans_invite(artiste), maxsplit=1)[0].strip()


class Meneurs:
    """À quel artiste compte chaque chanson. « artistes » : l'artiste de chacune, avec ses invités."""
    def __init__(self, artistes):
        self.bons, ensemble = (corrections() or {}).get('bons', {}), {}
        seuls = [cle_artiste(sans_invite(a)) for a in artistes]
        self.seuls = set(seuls)
        self.duos = {cle for cle, nombre in collections.Counter(seuls).items() if nombre > 1}
        for artiste, seul in zip(artistes, seuls):
            ensemble.setdefault(cle_artiste(chef_de_file(artiste)), set()).add(seul)
        self.chefs = {chef for chef, noms in ensemble.items() if len(noms) > 1}      # « Abraham Mateo, Farruko » et « Abraham Mateo, Yandel »

    def premier(self, artiste):
        """« Drake & Rihanna » compte pour « Drake », s'il a d'autres chansons."""
        seul = sans_invite(artiste)
        connu = seul if cle_artiste(seul) in self.bons else duo_connu(seul, self.bons)
        if connu:
            return self.bons[cle_artiste(connu)]        # un vrai duo : « Wisin & Yandel »
        chef = chef_de_file(seul)
        if cle_artiste(chef) in self.seuls:
            return chef
        if cle_artiste(seul) in self.duos:      # « Jesse & Joy » chantent toujours ensemble
            return seul
        return duo_connu(seul, self.duos) or (chef if cle_artiste(chef) in self.chefs else seul)


def series(noms):
    """Les volumes d'une même série : « D.J. Club Mix Vol. 1 », « D.J. Club Mix Vol. 3 ». Donne {nom de la série : ses chansons}.
    « noms » : {numéro : le nom d'artiste, ou le titre s'il n'y a pas d'artiste}"""
    trouvees = {}
    for numero, nom in noms.items():
        volume = VOLUME.match(' '.join(nom.replace('_', ' ').split()))
        if volume and len(simple(volume[1]).split()) > 1 and simple(volume[1])[0].isalpha():
            trouvees.setdefault(simple(volume[1]), []).append((numero, volume[1], int(volume[2])))
    series = {}
    for cle, volumes in trouvees.items():
        if len({v for _, _, v in volumes}) > 1:
            membres = {n for n, _, _ in volumes} | {n for n, nom in noms.items() if f'{simple(nom)} '.startswith(f'{cle} ')}
            series[Correcteur.plus_frequent(collections.Counter(ecrit for _, ecrit, _ in volumes))] = membres
    return series


def spectacles(liste):
    """Donne (les longs fichiers qui sont sûrement de l'humour, ceux qu'il faudrait regarder). Un megamix n'est ni l'un ni l'autre."""
    choisis, surs, a_voir = {r['chanson'] for r in liste.base.execute('SELECT chanson FROM humour')}, [], []
    for r in liste.base.execute("SELECT * FROM chansons WHERE md5 LIKE 'long %' OR length(empreinte) > ? ORDER BY chemin", (LONG_MIX * 32,)).fetchall():
        noms = simple(liste.noms_connus(r) + ' ' + ' '.join(liste.nom_lu(r)))
        if MOTS_MUSIQUE.search(noms) and not MOTS_HUMOUR.search(noms) or 'megamix' in noms.replace(' ', ''):
            continue
        (surs if r['id'] in choisis or MOTS_HUMOUR.search(noms) else a_voir).append(r)
    return surs, a_voir


def mettre_dans_humour(mots=''):
    """La personne dit qu'un long fichier est un spectacle d'humour."""
    liste = ouvrir_noms()
    _, a_voir = spectacles(liste)
    trouves = [r for r in a_voir if simple(mots) and simple(mots) in simple(os.fsdecode(r['chemin']))]
    if not trouves:
        print('Les longs fichiers qui pourraient être de l\'humour :', *(f'  {os.fsdecode(r["chemin"])}' for r in a_voir), sep='\n')
        raise Refus(f'Pour en mettre un dans « {HUMOUR} », écris un bout de son nom :  importer-musique humour "un bout du nom"')
    with liste.base:
        liste.base.executemany('INSERT OR REPLACE INTO humour VALUES (?)', [(r['id'],) for r in trouves])
    print(f'✔ {pluriel(len(trouves), "fichier va", "fichiers vont")} dans « {HUMOUR} ».')
    chercher_pochettes()


def regrouper_par_artiste(liste, plan):
    """Un artiste qui a au moins deux chansons seules a un dossier à son nom. Les autres, et les megamix, restent dans « Solo »."""
    humour = DossierArtiste((HUMOUR, HUMOUR))
    humour.nom = HUMOUR
    plan.update((r['id'], humour) for r in spectacles(liste)[0] if r['id'] in plan)
    noms, savoir = {n: liste.nom_lu(liste.chanson(n)) for n, album in plan.items() if album is None}, corrections()
    if savoir:
        plan.update((n, humour) for n, (artiste, _) in noms.items() if cle_artiste(sans_invite(artiste)) in savoir['comiques'])
        noms = {n: nom for n, nom in noms.items() if plan[n] is None}
    ensembles = series({n: artiste if simple(artiste) and simple(artiste) not in NOMS_VARIES else titre or liste.origine(liste.chanson(n)).stem
                        for n, (artiste, titre) in noms.items()}) if savoir else {}
    dans_serie = set().union(*ensembles.values())
    noms = {n: artiste for n, (artiste, titre) in noms.items() if n not in dans_serie and 'megamix' not in simple(titre)}
    meneurs, groupes = Meneurs(list(noms.values())), {}
    for numero, artiste in noms.items():
        artiste = meneurs.premier(artiste)
        if simple(artiste) and simple(artiste) not in NOMS_VARIES and not FAUX_NOM.fullmatch(artiste):
            groupes.setdefault(cle_artiste(artiste), []).append((numero, artiste))
    vrais = {tuple(map(simple, album)) for album in plan.values() if album}
    for lignes in [*groupes.values(), *([(n, nom) for n in membres] for nom, membres in ensembles.items())]:
        if len(lignes) < 2:
            continue
        ecrits = [a for _, a in lignes]
        nom = max(sorted(set(ecrits)), key=ecrits.count)
        dossier = dossier_existant(Path(), nom_de_fichier(nom)).name
        sous_dossier = nom_de_fichier(nom)
        if (simple(dossier), simple(sous_dossier)) in vrais:       # il a aussi un album à son nom
            sous_dossier += ' (solo)'
        endroit = DossierArtiste((dossier, sous_dossier))
        endroit.nom = nom + (' (solo)' if sous_dossier.endswith(' (solo)') else '')
        plan.update((n, endroit) for n, _ in lignes)


def dossier_commun(ici, artiste, titres):
    """Le dossier de l'album : celui où sont déjà la plupart de ses chansons, sinon celui qu'elles avaient avant « Solo »."""
    if len({d[1] for d in map(FIN_DISQUE.search, titres) if d}) > 1:
        titres = [FIN_DISQUE.sub('', t) for t in titres]        # « Album CD1 » et « Album CD2 » vont dans « Album »
    deja = [p[:2] for p in ici if len(p) in (3, 4) and p[0] != SOLO and cle_artiste(p[0]) == cle_artiste(artiste) and simple(p[1]) in map(simple, titres)]
    if deja:
        return max(sorted(set(deja)), key=deja.count)
    dossier = dossier_existant(Path(), nom_de_fichier(artiste))
    return dossier_existant(dossier, nom_de_fichier(max(sorted(set(titres)), key=titres.count))).parts


def plan_des_albums(liste, seulement=None):
    """{numéro de chanson : (artiste, album), ou None si elle va dans « Solo »}. La même règle sert à la tour et à la clé."""
    plan, par_nom, sans_artiste, ici = {}, {}, {}, {}
    avant = {r['chanson']: r['chemin'] for r in liste.base.execute('SELECT chanson, chemin FROM regroupees')}
    for r in liste.base.execute('SELECT id, chemin FROM chansons ORDER BY chemin').fetchall():
        parties = Path(os.fsdecode(avant.get(r['id'], r['chemin']))).parts
        if (seulement is not None and r['id'] not in seulement) or parties[0] == REBASSED or len(parties) > 3:
            continue        # plus de 3 : la personne a fait ses propres dossiers
        plan[r['id']], ici[r['id']] = None, Path(os.fsdecode(r['chemin'])).parts
        if len(parties) == 3 and not ALBUM_INCONNU.fullmatch(simple(parties[1])):
            groupes = sans_artiste if parties[0] == A_TRIER else par_nom
            groupes.setdefault(cle_album(parties[1]), []).append((r['id'], parties[0], parties[1]))
    ensembles = list(dossiers_de_la_personne(liste))
    for proches in [*par_nom.values(), *sans_artiste.values()]:
        artistes, ecrits = par_artiste(proches, ensembles), {ligne[0]: ligne for ligne in proches}
        for artiste, numeros in artistes.items():
            for lignes in meme_album([ecrits[n] for n in sorted(numeros)]):
                if len(lignes) > 1:
                    membres = [n for n, _, _ in lignes]
                    plan.update(dict.fromkeys(membres, dossier_commun([ici[n] for n in membres], artiste, [album for _, _, album in lignes])))
    regrouper_par_artiste(liste, plan)
    return plan


def disques(liste, plan):
    """{numéro de chanson : « CD1 »}, pour les albums qui ont au moins deux chansons sur au moins deux disques."""
    albums = {}
    for numero, album in plan.items():
        if album and not isinstance(album, DossierArtiste) and album[0] != A_TRIER:
            disque = liste.disque_de(liste.chanson(numero))
            if disque:
                albums.setdefault(album, {}).setdefault(disque, []).append(numero)
    return {n: f'CD{disque}' for par_disque in albums.values() if sum(len(ns) > 1 for ns in par_disque.values()) > 1
            for disque, ns in par_disque.items() for n in ns}


def dossier_album(chemin):
    """Le dossier de l'album d'une chanson : « Artiste/Album » pour « Artiste/Album/CD1/01 Titre.mp3 »."""
    dossier = os.path.dirname(chemin)
    return os.path.dirname(dossier) if dossier.count(b'/') == 2 and re.fullmatch(rb'CD\d+', os.path.basename(dossier)) else dossier


def albums_en_double(liste, plan):
    """{dossier de l'album : {dossier de chaque morceau : combien de chansons}}, pour les albums écrits de plusieurs façons par le même artiste."""
    morceaux = {}
    for numero, album in plan.items():
        if album and not isinstance(album, DossierArtiste) and simple(album[0]) not in NOMS_VARIES:
            morceau = liste.origine(liste.chanson(numero)).parts[:2]
            comptes = morceaux.setdefault(album, {})
            comptes[morceau] = comptes.get(morceau, 0) + 1
    return {album: comptes for album, comptes in morceaux.items() if len(comptes) > 1}


def doubles_a_voir(liste, plan):
    """Les albums en double que la personne n'a pas encore acceptés."""
    return {} if DOUBLES_ACCEPTES.exists() else albums_en_double(liste, plan)


def montrer_doubles():
    """La liste des albums en double, puis un OUI pour les réunir. Le son et les titres ne changent pas."""
    liste = ouvrir_noms()
    plan = plan_des_albums(liste)
    cds = disques(liste, plan)
    a_bouger = {album for n, album in plan.items() if album and geste(liste, liste.chanson(n), album, cds.get(n))}
    doubles = {album: comptes for album, comptes in albums_en_double(liste, plan).items() if album in a_bouger}
    if not doubles:
        raise Refus('Aucun album en double.')
    for album, comptes in sorted(doubles.items()):
        print(f'\n💿 {" / ".join(album)}')
        for morceau, combien in sorted(comptes.items(), key=lambda c: (-c[1], c[0])):
            print(f'     {pluriel(combien, "chanson", "chansons")} de  {" / ".join(morceau)}')
    if input(f'\n{pluriel(len(doubles), "album", "albums")} à réunir, et les prochains aussi. Écris OUI pour continuer : ').strip().upper() != 'OUI':
        raise Refus(ANNULE)
    DOUBLES_ACCEPTES.touch()
    subprocess.run(['sudo', 'systemctl', 'restart', '--no-block', 'importer-musique-noms.service'], check=True)
    print('✔ C\'est parti. Pour voir où c\'est rendu :  importer-musique\n  Pour revenir en arrière :  importer-musique annuler-doubles')


def annuler_doubles():
    liste = ouvrir_noms()
    DOUBLES_ACCEPTES.unlink(missing_ok=True)
    plan, faites = plan_des_albums(liste), 0
    doubles = albums_en_double(liste, plan)
    for numero in [n for n, album in plan.items() if album in doubles]:
        with verrou('musique'):
            chanson = liste.chanson(numero)
            fichier = MUSIQUE / os.fsdecode(chanson['chemin'])
            if liste.regroupee(chanson)[0] and not chanson['chemin'].startswith(os.fsencode(SOLO + '/')) and fichier.is_file() and place() > chanson['taille']:
                sortir(liste, chanson)
                faites += 1
    print(f'✔ {pluriel(faites, "chanson est retournée", "chansons sont retournées")} dans leur dossier d\'avant.')


def mettre_dans_solo(liste, chanson, artiste=None):
    """Dans « Solo », ou dans le dossier de l'artiste. L'artiste et le titre restent. L'album d'avant est noté dans la liste, pour pouvoir y revenir."""
    vieux, origine = Path(os.fsdecode(chanson['chemin'])), liste.origine(chanson)
    tags, avant = liste.tags(chanson), lire_etiquettes(MUSIQUE / vieux)
    nom = {**dict.fromkeys(CHAMPS_ALBUM), 'album': artiste.nom if artiste else SOLO, 'album_artist': artiste.nom.removesuffix(' (solo)') if artiste else VARIES}
    if len(origine.parts) > 1 and origine.parts[0] not in (A_TRIER, SOLO):      # le nom du fichier en sait parfois plus que ses tags
        titre = PISTE.sub('', origine.stem, count=1) if len(origine.parts) == 3 else origine.stem
        nom.update({k: v for k, v in (('artist', tags.get('album_artist') or origine.parts[0]), ('title', titre)) if not tags.get(k)})
    complet = {**tags, **{k: nom[k] for k in ('artist', 'title') if k in nom}}
    base = origine.stem
    if est_nommee(complet):
        deja = simple(complet['title']).startswith(simple(complet['artist']) + ' ')     # le titre commence déjà par l'artiste
        base = complet['title'] if deja else f'{complet["artist"]} - {complet["title"]}'
    liste.retenir(chanson, {k: avant[k] for k in nom})
    if artiste:
        vers = Path(*artiste, (nom_de_fichier(complet.get('title') or base) or 'chanson') + vieux.suffix)
        renommer(liste, chanson, nom, {}, vers=vers, etat=chanson['nom'], regrouper=True)
        return
    vers = vieux if vieux.parts[0] == SOLO else Path(SOLO, (nom_de_fichier(base) or 'chanson') + vieux.suffix)
    renommer(liste, chanson, nom, {}, vers=vers, etat=chanson['nom'], regrouper=True)


def sortir(liste, chanson):
    """La chanson reprend ses propres étiquettes et sa place d'avant."""
    vers = liste.origine(chanson).with_suffix(Path(os.fsdecode(chanson['chemin'])).suffix)
    renommer(liste, chanson, {}, {}, vers=vers, etat=chanson['nom'])


def rejoindre(liste, chanson, artiste, titre, disque=None):
    """Met la chanson avec le reste de son album, rangé sous un autre artiste, ou dans le dossier de son disque."""
    ici, origine = Path(os.fsdecode(chanson['chemin'])), liste.origine(chanson)
    avant = lire_etiquettes(MUSIQUE / ici)
    liste.retenir(chanson, {k: avant.get(k) for k in ('album', 'album_artist', 'disc')})
    nom = dict(liste.regroupee(chanson)[1])         # si elle était dans « Solo », son album revient
    if artiste not in (A_TRIER, origine.parts[0]):
        nom['album_artist'] = artiste
    if simple(titre) != simple(origine.parts[1]):
        nom['album'] = titre
    if disque:
        nom['disc'] = disque.removeprefix('CD')
    dossier = Path(artiste, titre, disque or '')
    renommer(liste, chanson, nom, {}, vers=dossier / origine.with_suffix(ici.suffix).name, etat=chanson['nom'], regrouper=True)


def geste(liste, chanson, album, disque=None):
    """Ce qu'il faut faire pour que la chanson soit à sa place dans le plan, ou None si elle y est déjà."""
    ici, regroupee = Path(os.fsdecode(chanson['chemin'])).parts, liste.regroupee(chanson)[0]
    if album is None:
        a_sa_place = ici[0] == SOLO and (regroupee or len(ici) > 2)
        return None if a_sa_place else mettre_dans_solo
    voulu = (*album, disque) if disque else tuple(album)
    if ici[:-1] == voulu:
        return None
    if isinstance(album, DossierArtiste):
        return lambda l, c: mettre_dans_solo(l, c, album)
    if liste.origine(chanson).parts[:-1] == voulu:
        return sortir if regroupee else None
    return lambda l, c: rejoindre(l, c, *voulu)


def retenir_toutes(liste, chansons):
    """Note d'un coup les étiquettes d'un lot de chansons, avant d'en déplacer une seule. Attendre le disque à chaque chanson serait très long."""
    for chanson in chansons:
        fichier = MUSIQUE / os.fsdecode(chanson['chemin'])
        if not chanson['chemin'].startswith(os.fsencode(SOLO + '/')) and fichier.is_file():
            avant = lire_etiquettes(fichier)
            liste.retenir(chanson, {k: avant[k] for k in (*CHAMPS_ALBUM, 'artist', 'title')})
    liste.graver()


def regrouper_lot(liste, plan, cds, numeros):
    """Donne le nombre de chansons qui ont changé de place."""
    faites = 0
    with verrou('musique'):
        lot = [(c, geste(liste, c, plan[c['id']], cds.get(c['id']))) for c in filter(None, map(liste.chanson, numeros))]
        lot = [(c, action) for c, action in lot if action and (MUSIQUE / os.fsdecode(c['chemin'])).is_file()]
        retenir_toutes(liste, [c for c, action in lot if action is not sortir])
        for chanson, action in lot:
            if place() > chanson['taille']:
                RATES.tenter(liste, chanson['id'], action, liste, chanson)
                faites += chanson['id'] not in RATES.chansons
    return faites


def poser_fichier(fichier, contenu):
    if contenu and not (fichier.is_file() and fichier.read_bytes() == contenu):
        temp = IMPORT / f'nom-{fichier.name}'
        temp.write_bytes(contenu)
        os.replace(temp, fichier)


def dessin(nom, extension='.jpg'):
    """L'image faite par la personne si elle a été prise sur sa clé, sinon la mienne."""
    return next((f.read_bytes() for f in (IMAGES / f'{nom}{extension}', DESSINS / f'{nom}{extension}') if f.is_file()), b'')


def habiller_solo():
    """« Solo » et « Rebassed » ont leur propre image. Sinon, Jellyfin prend l'image d'une de leurs chansons."""
    if (MUSIQUE / SOLO).is_dir():
        poser_fichier(MUSIQUE / SOLO / 'album.nfo', FICHE_SOLO.encode())
        poser_fichier(MUSIQUE / SOLO / 'cover.jpg', dessin('solo'))
    if (MUSIQUE / REBASSED).is_dir():
        poser_fichier(MUSIQUE / REBASSED / 'cover.jpg', dessin('rebassed'))


def prendre_images(racine):
    """Les pochettes que la personne a faites pour « Solo » et « Rebassed », sur sa clé."""
    for dossier in Path(racine).iterdir():
        if simple(dossier.name) not in (simple(SOLO), simple(REBASSED)) or dossier.is_symlink() or not dossier.is_dir():
            continue
        for image in sorted(dossier.iterdir()):
            if image.name.lower() in ('cover.jpg', 'cover.jpeg', 'cover.png', 'folder.jpg') and stat.S_ISREG(image.lstat().st_mode) \
                    and image.stat().st_size <= POCHETTE_MAX and est_image(image.read_bytes()):
                IMAGES.mkdir(exist_ok=True)
                poser_fichier(IMAGES / f'{simple(dossier.name)}.jpg', image.read_bytes())
                break


def corriger_solo(liste, chanson):
    renommer(liste, chanson, {**dict.fromkeys(CHAMPS_ALBUM), 'album': SOLO, 'album_artist': VARIES}, {},
             vers=Path(os.fsdecode(chanson['chemin'])), etat=chanson['nom'], regrouper=True)


def verifier_solo(liste):
    """Une seule fois : toutes les chansons de « Solo » doivent avoir le même album et le même artiste d'album."""
    if SOLO_VERIFIE.exists():
        return
    lignes = [r for r in liste.base.execute('SELECT * FROM chansons ORDER BY chemin').fetchall() if r['chemin'].startswith(os.fsencode(SOLO + '/'))]
    corrigees, avancement = 0, Avancement(f'Vérification de « {SOLO} »')
    for i, r in enumerate(lignes, 1):
        avancement.montrer(i, len(lignes))
        fichier = MUSIQUE / os.fsdecode(r['chemin'])
        if not liste.regroupee(r)[0] or not fichier.is_file():
            continue
        etiquettes_solo = lire_etiquettes(fichier)
        if (etiquettes_solo['album'], etiquettes_solo['album_artist']) == ([SOLO], [VARIES]) and not artistes_en_trop(fichier):
            continue
        with verrou('musique'):
            chanson = liste.chanson(r['id'])
            if chanson and chanson['chemin'] == r['chemin'] and fichier.is_file() and place() > chanson['taille']:
                RATES.tenter(liste, r['id'], corriger_solo, liste, chanson)
                corrigees += r['id'] not in RATES.chansons
    SOLO_VERIFIE.touch()
    if corrigees:
        print(f'✔ {pluriel(corrigees, "chanson corrigée", "chansons corrigées")} dans « {SOLO} » : elles avaient un autre artiste d\'album.', flush=True)


def regrouper_seules(liste):
    """Met la tour dans le même ordre que la clé : les albums ensemble, les chansons seules avec leur artiste, et le reste dans « Solo »."""
    if SANS_SOLO.exists():
        return
    plan = plan_des_albums(liste)
    doubles = doubles_a_voir(liste, plan)
    cds = disques(liste, plan)
    a_faire = [n for n, album in plan.items() if album not in doubles and geste(liste, liste.chanson(n), album, cds.get(n))]
    if a_faire:
        print(f'📀 {pluriel(len(a_faire), "chanson", "chansons")} à regrouper : les albums, les dossiers d\'artistes et « {SOLO} »…', flush=True)
    faites, avancement = 0, Avancement('Regroupement')
    for debut in range(0, len(a_faire), LOT):
        faites += regrouper_lot(liste, plan, cds, a_faire[debut:debut + LOT])
        avancement.montrer(min(debut + LOT, len(a_faire)), len(a_faire))
    habiller_solo()
    for dossier in {(MUSIQUE / os.fsdecode(c['chemin'])).parent for c in filter(None, map(liste.chanson, cds))}:
        if re.fullmatch(r'CD\d+', dossier.name) and dossier.is_dir():
            poser_fichier(dossier / 'cover.png', dessin('disque', '.png'))
    if (MUSIQUE / SOLO).is_dir():
        verifier_solo(liste)
    if faites:
        seules, artistes = sum(album is None for album in plan.values()), {a for a in plan.values() if isinstance(a, DossierArtiste)}
        print(f'✔ Albums regroupés, avec {pluriel(len(artistes), "dossier d\'artiste", "dossiers d\'artistes")} et '
              f'{pluriel(seules, "chanson seule", "chansons seules")} dans « {SOLO} ».', flush=True)


# ───────── 5 bis. Corriger les noms d'après ce que la tour sait déjà ─────────

A_IDENTIFIER = 'À identifier'     # les pistes de CD sans nom, quand même leur dossier ne dit rien
AJOUT = re.compile(r' ?[,;&/]| \(?(?:feat|ft|featuring|with|avec|vs|x|y|and|et)\b', re.IGNORECASE)
NUMERO_PISTE = re.compile(r'(?:\d{1,3} )?(?:piste|track|audiotrack) ?(\d{1,3})(?: \d{1,2})?(?: \(\d+\))*', re.IGNORECASE)
# Des dossiers où la personne a mis un peu de tout : leur nom n'est pas celui d'un CD
VRAC = re.compile(r'\b(classer|trier|dossier|cd audio|megamix|accapella|acapella|car|music|musique|unknown|varie|varies|variee)\b')
GENRES = {'audio cd', 'dance', 'latin', 'rock', 'punk', 'country', 'house', 'pop', 'rap'}      # « Dance 90 » aussi
VRAC_TITRE = re.compile(r'megamix|mega mix|minimix|mini mix|mashup|\bvs\b|star academie')
FIN_DE_TITRE = re.compile(r'[(\[]|\d{4}$|(?:official|officiel|video|audio|clip|web clip|videoclip|lyrics?|paroles?|letra|live|hd|hq|full|remix|rremix|original|with|traduction|traducao)\b')
# « Daddy Yankee y Nicky Jam », « Daddy Yankee 🐝 Rkm & Ken-Y »
AVEC_UN_AUTRE = re.compile(COLLABORATION.pattern + r'| y | \+ | [^\w\s!-/:-@\[-`{-~’…]+ ', re.IGNORECASE)
VOLUME = re.compile(r'(.+?),? (?:#|n° ?|vol(?:ume)?\.? ?)?(\d{1,4})\b', re.IGNORECASE)
REPRISE = re.compile(r'(.+?) ?\( ?([^()]{3,30}) COVER ?\)$')      # « Titre (French version) (Une telle cover) »


@functools.cache
def lire_artistes():
    """Les bonnes façons d'écrire les artistes, et ceux qu'on reconnaît au début d'un titre. C'est une liste générale, à côté du programme."""
    try:
        savoir = json.loads((DESSINS / 'artistes.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    savoir['bons'] = {cle_artiste(faux): bon for bon, autres in savoir['ecritures'].items() for faux in (bon, *autres)}
    savoir['homonymes'] = {cle_artiste(a) for a in savoir['homonymes']}
    savoir['comiques'] = {cle_artiste(a) for a in savoir['humoristes']}
    return savoir


def corrections():
    """Ce que la tour sait des artistes, ou None si la personne a remis les noms d'avant."""
    return None if SANS_CORRECTIONS.exists() else lire_artistes()


class Correcteur:
    """Dit ce qu'il faut changer dans le nom d'une chanson. Ne lit que la liste, jamais les fichiers."""
    def __init__(self, savoir, chansons):
        """« chansons » : [(artiste, titre, chemin d'origine, chemin sur la clé)]"""
        self.savoir, ecrits, self.dossiers = savoir, {}, {}     # dossiers : {dossier de la clé : l'album de chacune de ses chansons, ou None}
        for artiste, _, origine, cle in chansons:
            premier = self.premier(artiste)[0]
            if premier:
                comptes = ecrits.setdefault(cle_artiste(premier), {})
                comptes[premier] = comptes.get(premier, 0) + 1
            if cle:
                self.dossiers.setdefault(cle.parent, []).append(origine.parts[:2] if len(origine.parts) == 3 else None)
        # Le même artiste écrit « AKON » et « Akon » : l'écriture la plus fréquente gagne, et pas tout en majuscules
        self.comptes = {cle: sum(noms.values()) for cle, noms in ecrits.items()}
        self.bons = {cle: self.plus_frequent(noms) for cle, noms in ecrits.items() if cle not in savoir['homonymes']}
        self.bons.update(savoir['bons'])
        surs = [n for cle, noms in ecrits.items() for n in noms if sum(noms.values()) >= 2 and len(simple(n).split()) >= 2]
        self.connus = {tuple(simple(n).split()): self.bons.get(cle_artiste(n), n)
                       for n in (*surs, *savoir['connus'], *savoir['humoristes'], *(f for autres in savoir['ecritures'].values() for f in autres)) if simple(n)}

    @staticmethod
    def plus_frequent(noms):
        return max(sorted(noms), key=lambda n: (noms[n], not n.isupper()))

    def premier(self, artiste):
        """« Wisin & Yandel feat. Akon » donne (« Wisin & Yandel », « feat. Akon »)."""
        if cle_artiste(artiste) in self.savoir['bons']:
            return artiste, ''
        seul = duo_connu(artiste, self.savoir['bons']) or COLLABORATION.split(sans_invite(artiste), maxsplit=1)[0].rstrip()
        return seul, artiste[len(seul):]

    def bien_ecrit(self, artiste):
        premier, suite = self.premier(artiste)
        return self.bons.get(cle_artiste(premier), premier) + suite if premier else artiste

    def couper(self, texte):
        """« Boney M Daddy cool » donne (« Boney M », « Daddy cool »), si l'artiste est connu. Sinon None."""
        mots = [(m.start(), m.end()) for m in re.finditer(r"[^\W_]+(?:[.'’][^\W_]+)*\.?", texte)]
        simples = [simple(texte[a:b]).split() for a, b in mots]
        for n in range(min(len(mots) - 1, 7), 0, -1):
            nom = self.connus.get(tuple(s for bout in simples[:n] for s in bout))
            if nom:
                return nom, texte[mots[n - 1][1]:]
        if len(mots) > 9 or re.search(r'[)\]]$| x ', texte):
            return None         # la fin n'est pas l'artiste : une liste de noms, ou « (feat. Un tel) »
        for n in range(min(len(mots) - 1, 5), 0, -1):
            nom = self.connus.get(tuple(s for bout in simples[-n:] for s in bout))
            if nom and len(simple(nom)) >= 6 and simple(nom) not in NOMS_VARIES:
                return nom, re.sub(r"(\b(de|par|by)|\bd['’])\s*$", '', texte[:mots[-n][0]], flags=re.IGNORECASE)
        return None

    def sans_nom(self, piste, cle):
        """Une « Piste 05 » d'un CD copié sans ses noms : son dossier dit souvent de quel CD elle vient."""
        dossier = cle.parent if cle else Path()
        nom = propre(dossier.name)
        vrais = self.dossiers.get(dossier, [])
        album = max(sorted(set(filter(None, vrais))), key=vrais.count, default=None)
        numero = f'Piste {int(piste):02d}'
        if album and vrais.count(album) >= max(3, len(vrais) / 2) and album[0] != A_TRIER:
            return {'title': numero, 'album': album[1], 'album_artist': album[0], 'artist': album[0], 'track': str(int(piste))}
        if not simple(nom) or simple(nom) in PAS_ALBUM or re.sub(r' \d+$', '', simple(nom)) in GENRES or VRAC.search(simple(nom)) or FAUX_NOM.fullmatch(nom):
            return {'title': f'{numero} ({nom})' if simple(nom) else numero, 'album': A_IDENTIFIER, 'album_artist': A_IDENTIFIER, 'artist': A_IDENTIFIER, 'track': None}
        return {'title': numero, 'album': nom, 'album_artist': VARIES, 'artist': VARIES, 'track': str(int(piste))}

    def corriger(self, artiste, titre, origine, cle):
        """Donne ce qui change : {champ : valeur}. {} si le nom est déjà bon."""
        piste = NUMERO_PISTE.fullmatch(titre or origine.stem)
        if piste and simple(artiste) in ('', simple(A_TRIER)):
            return self.sans_nom(piste[1], cle)
        vrai = self.pris_pour_un_titre(artiste, titre, origine)
        if vrai:
            return vrai
        dans_album = len(origine.parts) == 3
        nom = self.corriger_album(origine) if dans_album else {}
        if artiste and (dans_album or simple(artiste) not in NOMS_VARIES):
            bon = self.bien_ecrit(artiste)
            if bon != artiste:
                nom['artist'] = bon
            nom.update(self.sans_repeter(artiste, titre) or self.sans_repeter(bon, titre))
        elif not dans_album:
            nom = self.trouver_artiste(titre or origine.stem)
        return nom

    def est_connu(self, artiste):
        return tuple(simple(artiste).split()) in self.connus or cle_artiste(artiste) in self.savoir['bons']

    def pris_pour_un_titre(self, artiste, titre, origine):
        """« Colonel Reyel/Love Story - (Clip officiel) » : l'artiste est le dossier, pas « Love Story ». Donne le vrai nom, ou {}."""
        dossier, lu = origine.parts[0], deviner(origine.stem)
        if len(origine.parts) != 2 or dossier in (A_TRIER, SOLO) or not artiste or lu.get('artist') != artiste or self.est_connu(artiste):
            return {}
        chef, fin = self.premier(dossier)[0], lu['title']
        if not self.est_connu(chef) and (any(map(self.est_connu, COLLABORATION.split(sans_invite(artiste)))) or not (
                self.comptes.get(cle_artiste(chef)) or FIN_DE_TITRE.match(fin if fin[0] in '([' else simple(fin)))):
            return {}
        debut = re.match(r'(.+?) [-–—] ', titre)
        if debut and simple(debut[1]) == simple(dossier):
            titre = titre[debut.end():]
        elif titre == fin:
            titre = origine.stem
        return {'artist': self.bien_ecrit(dossier), 'title': titre.strip()}

    def sans_repeter(self, artiste, titre):
        """« Akon - Beautiful » d'Akon devient « Beautiful ». « Ça me manque - Éric Lapointe » donne aussi le vrai artiste."""
        premier = self.premier(artiste)[0]
        pareil = re.match(re.escape(artiste) + r' [-–—|] (?=.*\w)', titre, re.IGNORECASE)
        if pareil and simple(titre[pareil.end():]) not in ('mix', 'youtube', *NOMS_VARIES):
            return {'title': titre[pareil.end():].strip()}     # « Corona feat. Ice Mc - Megamix »
        debut = re.match(r'(.+?) ?(?: [-–—|]|[:|]|-) ', titre)
        fin = titre[debut.end():].strip() if debut else ''
        if simple(fin) in ('', 'mix', 'youtube', *NOMS_VARIES) or cle_artiste(self.bien_ecrit(debut[1])) != cle_artiste(premier):
            return {}
        envers = self.a_l_envers(premier, fin)
        return {'artist': envers[0], 'title': f'{debut[1]} {envers[1]}'.strip()} if envers else {'title': fin}

    def a_l_envers(self, artiste, titre):
        """« Ça me manque - Éric Lapointe (vidéo) » : l'artiste est dans le titre. Donne (« Éric Lapointe », « (vidéo) »), ou None."""
        fin = sans_invite(re.sub(r'( letra| paroles| lyrics|[(|\[].*)$', '', titre, flags=re.IGNORECASE))
        vrai = self.connus.get(tuple(simple(fin).split()))
        sur = vrai and ':' not in titre and self.comptes.get(cle_artiste(vrai), 0) >= 5
        inconnu = self.comptes.get(cle_artiste(artiste), 0) <= 2 and cle_artiste(artiste) not in self.savoir['bons']
        return (vrai, titre[len(fin):].strip()) if sur and inconnu else None

    def trouver_artiste(self, texte):
        """L'artiste écrit dans le titre, si on est sûr de le reconnaître."""
        bouts = [b.strip() for b in re.split(r'\||_ ', texte)]
        if len(bouts) >= 3 and re.match(r'La Voix \d', texte):
            return {'artist': bouts[1], 'title': f'{bouts[-1]} ({bouts[0]})'}
        texte = propre_titre(texte)
        reprise = REPRISE.fullmatch(texte)
        if reprise:
            return {'artist': reprise[2].strip().title(), 'title': reprise[1]}
        coupe = None if VRAC_TITRE.search(simple(texte)) else self.couper(texte)
        if not coupe or not simple(coupe[1]):
            return {}
        artiste, titre = coupe[0], coupe[1].lstrip('! ')
        invite = re.match(r'\s*((?:feat|ft|featuring|with|&|et|y)\.? .+?)(?: [-–|/]+ ?|[-:] )(.+)', titre, re.IGNORECASE)
        if invite and simple(invite[2]):
            return {'artist': f'{artiste} {invite[1].strip()}', 'title': propre_titre(invite[2])}
        # « Sash! feat Tina Cousins Mysterious Times » : on ne sait pas où finit l'invité, le titre reste au complet
        return {'artist': artiste, 'title': texte if re.match(r'\s*(feat|ft|featuring|with|&|et|y)\.? ', titre, re.IGNORECASE) else propre_titre(titre)}

    def corriger_album(self, origine):
        artiste, album = origine.parts[:2]
        nom = {}
        regle = self.savoir['albums'].get(album)
        if regle and artiste in regle['artistes']:
            nom = {'album': regle['album']}
            if regle.get('ensemble') and artiste != VARIES:     # le même album était coupé en deux
                nom['album_artist'] = VARIES
            if regle.get('vrai_artiste'):
                nom.update(artist=regle['vrai_artiste'], album_artist=regle['vrai_artiste'])
            return nom
        bon = html.unescape(re.sub(r'^\d{4} (?=.+ - )', '', album))
        debut, _, fin = bon.partition(' - ')
        if fin and bon != album and cle_artiste(debut) == cle_artiste(artiste):
            bon = re.sub(r' - \(single\)$', '', fin, flags=re.IGNORECASE)
        if bon != album:
            nom['album'] = bon
        if artiste not in (A_TRIER, SOLO) and cle_artiste(self.bien_ecrit(artiste)) != cle_artiste(artiste):
            nom['album_artist'] = self.bien_ecrit(artiste)
        return nom


def propre_titre(texte):
    """Enlève ce qui traîne autour d'un titre pris dans un nom de fichier : « (2) », « .wmv »… « Artiste "Titre" » devient « Artiste - Titre »."""
    texte = ' '.join(texte.replace('\\"', '"').split())
    for _ in range(3):
        texte = re.sub(r'(?:\.(?:wmv|mp4|mpg|avi)|_youtube_original| \(\d{1,2}\))$', '', texte, flags=re.IGNORECASE)
    texte = re.sub(r'(?<=\w) [\\_]?["“„]([^"“”„]+)["”“]?', r' - \1 ', texte)
    texte = ' '.join(re.sub(r'[_♫"“”„]', ' ', texte).split())
    return texte.lstrip(' -–—|:/,;~!*#.').rstrip(' -–—|:/,;~*@\\')


def corriger_noms(liste):
    """Les fautes dans les noms d'artistes, les artistes cachés dans les titres, et les « Piste 05 » avec leur CD. Tout peut revenir : annuler-corrections."""
    savoir = corrections()
    if not savoir:
        return
    vues = {r['chanson']: Path(os.fsdecode(r['chemin'])) for r in liste.base.execute('SELECT chanson, min(chemin) AS chemin FROM vues GROUP BY chanson')}
    chansons, lues, avancement = liste.base.execute('SELECT * FROM chansons ORDER BY chemin').fetchall(), {}, Avancement('Lecture des noms')
    for i, r in enumerate(chansons):
        avancement.montrer(i, len(chansons))
        nom = None if r['chemin'].startswith(os.fsencode(REBASSED + '/')) else RATES.tenter(liste, r['id'], liste.nom_lu, r)
        if nom:
            lues[r['id']] = (*nom, liste.origine(r), vues.get(r['id']))
    correcteur = Correcteur(savoir, lues.values())
    deja = {r['chanson']: json.loads(r['fait']) for r in liste.base.execute('SELECT chanson, fait FROM corrigees')}
    a_faire = {numero: nom for numero, nom in ((n, correcteur.corriger(*lu)) for n, lu in lues.items()) if nom and deja.get(numero) != nom}
    if not a_faire:
        return
    print(f'✏ {pluriel(len(a_faire), "nom à corriger", "noms à corriger")}…', flush=True)
    faits, avancement, numeros = 0, Avancement('Corrections'), list(a_faire)
    for debut in range(0, len(numeros), LOT):
        faits += corriger_lot(liste, {n: a_faire[n] for n in numeros[debut:debut + LOT]}, correcteur)
        avancement.montrer(min(debut + LOT, len(numeros)), len(numeros))
    print(f'✔ {pluriel(faits, "nom corrigé", "noms corrigés")}. Pour revenir en arrière :  importer-musique annuler-corrections', flush=True)


def corriger_lot(liste, noms, correcteur):
    """« noms » : {numéro : ce qui change}. Donne le nombre de noms corrigés."""
    with verrou('musique'):
        lot = [c for c in filter(None, map(liste.chanson, noms)) if (MUSIQUE / os.fsdecode(c['chemin'])).is_file() and place() > c['taille']]
        for c in lot:
            avant = {**lire_etiquettes(MUSIQUE / os.fsdecode(c['chemin'])), **liste.regroupee(c)[1]}
            with liste.base:
                liste.base.execute('INSERT OR IGNORE INTO corrigees VALUES (?,?,?,?)', (c['id'], os.fsencode(liste.origine(c)), json.dumps(avant), '{}'))
        liste.graver()
        for c in lot:
            RATES.tenter(liste, c['id'], corriger_nom, liste, c, noms[c['id']], correcteur)
    return sum(c['id'] not in RATES.chansons for c in lot)


def corriger_nom(liste, chanson, change, correcteur):
    tags = liste.tags(chanson)
    nom, de_l_album = dict(change), tags.get('album_artist')
    if de_l_album and 'album_artist' not in nom and correcteur.bien_ecrit(de_l_album) != de_l_album:
        nom['album_artist'] = correcteur.bien_ecrit(de_l_album)
    artiste, titre = liste.nom_lu(chanson)      # parfois connus seulement par le nom du fichier, qui va changer
    lus = {'artist': artiste, 'title': titre or PISTE.sub('', liste.origine(chanson).stem, count=1)}
    nom = {**{k: v for k, v in lus.items() if v and not tags.get(k)}, **nom}
    renommer(liste, chanson, nom, tags, etat=chanson['nom'])
    with liste.base:
        liste.base.execute('UPDATE corrigees SET fait=? WHERE chanson=?', (json.dumps(change), chanson['id']))


def cle_chanson(artiste, titre):
    """La même clé pour « Daft Punk - One More Time (Official Video) » et « One More Time ». Un remix ou un concert garde son mot, donc une autre clé."""
    titre = re.sub(r'[(\[ ](feat|ft|featuring)\b.*', '', titre, flags=re.IGNORECASE)
    mots = simple(re.sub(r'\b(official |music )+(video|audio)\b', 'video', simple(titre)))
    mots = VIDEO.sub(' ', mots).split()
    artiste = cle_artiste(COLLABORATION.split(sans_invite(artiste), maxsplit=1)[0])
    debut = next((n for n in range(1, len(mots)) if ''.join(mots[:n]) == artiste), 0)       # « Artiste Titre »
    mots = mots[debut:]
    return (artiste, ' '.join(mots)) if artiste and mots else None


def meme_enregistrement(a, b, ecart):
    """Moins sévère que « meme_son » : une vidéo peut avoir quelques secondes de plus au début ou à la fin. Le milieu doit être le même partout."""
    if len(a) > len(b):
        a, b = b, a
    n, m, bout = len(a) // 4, len(b) // 4, EMPREINTE_MIN
    if not fiable(a) or m - n > ecart * 8:
        return False
    marge, decalages = ecart * 8, []
    for i in range(1, 8):
        debut = i * (n - bout) // 8
        x = int.from_bytes(a[debut * 4:(debut + bout) * 4], 'little')
        essais = range(max(debut - marge, 0), min(debut + marge, m - bout) + 1)
        score, ou = min(((x ^ int.from_bytes(b[j * 4:(j + bout) * 4], 'little')).bit_count(), j) for j in essais)
        if score < 0.25 * 32 * bout:
            decalages.append(ou - debut)
    return len(decalages) >= 6 and max(decalages) - min(decalages) <= 4


def est_doublon(liste, a, b):
    """Vrai si c'est le même son, avec plus de tolérance quand l'une est la vidéo de l'autre. Une version rebassée, un remix ou un montage de DJ n'en est pas un."""
    noms = [liste.noms_connus(r) for r in (a, b)]
    stems = [[Path(c).stem for c in nom.split(' / ')] for nom in noms]
    if any(REBASSEE.search(nom) for nom in noms) or {frozenset(familles(x)) for x in stems[0]} != {frozenset(familles(x)) for x in stems[1]}:
        return False
    video = any(VIDEO.search(simple(x)) for x in (*stems[0], *stems[1]))
    if not meme_enregistrement(a['empreinte'], b['empreinte'], ECART_VIDEO if video else ECART_AUDIO):
        return False
    graves = [[float(x) for x in liste.graves_de(r).split()] for r in (a, b)]
    return all(graves) and all(abs(x - y) <= 2 * GRAVES_DIFFERENTS for x, y in zip(*graves))


def en_texte(ligne):
    return {k: ['octets', base64.b64encode(v).decode()] if isinstance(v, bytes) else v for k, v in dict(ligne).items()}


def en_ligne(texte):
    return {k: base64.b64decode(v[1]) if isinstance(v, list) else v for k, v in texte.items()}


def ecarter(liste, garde, doublon, dans_album):
    """Met le doublon de côté. Si lui seul était dans un album, la chanson gardée y prend sa place."""
    vieux = Path(os.fsdecode(doublon['chemin']))
    a_cote = DOUBLONS / f'{doublon["id"]} {vieux.name}'
    vues = [en_texte(v) for v in liste.base.execute('SELECT cle, chemin FROM vues WHERE chanson=?', (doublon['id'],))]
    regroupee = liste.base.execute('SELECT * FROM regroupees WHERE chanson=?', (doublon['id'],)).fetchone()
    avant = {'ligne': en_texte(doublon), 'vues': vues, 'regroupee': en_texte(regroupee) if regroupee else None,
             'garde': [str(liste.origine(garde)), {**lire_etiquettes(MUSIQUE / os.fsdecode(garde['chemin'])), **liste.regroupee(garde)[1]}]}
    vraies = {**lire_etiquettes(MUSIQUE / vieux), **liste.regroupee(doublon)[1]}
    place_du_doublon = liste.origine(doublon)
    with liste.base:
        liste.base.execute('INSERT OR REPLACE INTO doublons VALUES (?,?,?,?)', (doublon['id'], garde['id'], a_cote.name, json.dumps(avant)))
    liste.graver()
    os.replace(MUSIQUE / vieux, a_cote)
    with liste.base:
        liste.base.execute('UPDATE vues SET chanson=? WHERE chanson=?', (garde['id'], doublon['id']))
        liste.base.execute('DELETE FROM regroupees WHERE chanson=?', (doublon['id'],))
        liste.base.execute('DELETE FROM chansons WHERE id=?', (doublon['id'],))
    if dans_album:
        nom = {k: vraies[k] for k in CHAMPS_ALBUM}
        renommer(liste, garde, nom, {}, vers=place_du_doublon.with_suffix(Path(os.fsdecode(garde['chemin'])).suffix), etat=garde['nom'])
    enlever_vide((MUSIQUE / vieux).parent)
    horodater(DETAILS, f'🗂 doublon mis de côté : {vieux}  →  la version gardée est {os.fsdecode(liste.chanson(garde["id"])["chemin"])}')


def ecarter_doublons(liste):
    """La même chanson en double, ou sa vidéo et son audio : le plus gros fichier reste, l'autre est mis de côté."""
    if not DOUBLONS_ACCEPTES.exists():
        return
    DOUBLONS.mkdir(exist_ok=True)
    groupes, plan = {}, plan_des_albums(liste)
    refuses = {r['chanson'] for r in liste.base.execute('SELECT chanson FROM doublons WHERE garde = 0')}      # la personne les a remis
    chansons, avancement = liste.base.execute('SELECT * FROM chansons ORDER BY chemin').fetchall(), Avancement('Lecture des noms')
    for i, r in enumerate(chansons):
        avancement.montrer(i, len(chansons))
        artiste, titre = RATES.tenter(liste, r['id'], liste.nom_lu, r) or ('', '')
        cle = cle_chanson(artiste, titre or PISTE.sub('', liste.origine(r).stem, count=1))
        if cle and r['id'] not in refuses and not r['chemin'].startswith(os.fsencode(REBASSED + '/')):
            groupes.setdefault(cle, []).append(r['id'])
    ecartes, avancement = 0, Avancement('Recherche des doublons')
    for i, numeros in enumerate(groupes.values()):
        avancement.montrer(i, len(groupes))
        if len(numeros) > 1:
            ecartes += ecarter_groupe(liste, numeros, plan)
    if ecartes:
        print(f'🗂 {pluriel(ecartes, "doublon mis de côté", "doublons mis de côté")}, rien n\'est effacé. La liste :  importer-musique liste-doublons', flush=True)


def ecarter_groupe(liste, numeros, plan):
    """Donne le nombre de doublons écartés, dans les chansons qui ont le même artiste et le même titre."""
    ecartes, gardes = 0, []
    for chanson in sorted(filter(None, map(liste.chanson, numeros)), key=lambda c: -c['taille']):       # le plus gros fichier en premier
        for numero in gardes:
            with verrou('musique'):
                garde, doublon = liste.chanson(numero), liste.chanson(chanson['id'])
                fichiers = [MUSIQUE / os.fsdecode(c['chemin']) for c in (garde, doublon) if c]
                if len(fichiers) < 2 or not all(f.is_file() for f in fichiers) or place() < garde['taille'] \
                        or not RATES.tenter(liste, chanson['id'], est_doublon, liste, garde, doublon):
                    continue
                albums = [plan.get(c['id']) for c in (garde, doublon)]
                vrais = [bool(a) and not isinstance(a, DossierArtiste) for a in albums]
                if all(vrais) and tuple(albums[0]) != tuple(albums[1]):     # deux vrais albums : aucun ne perd sa chanson
                    continue
                RATES.tenter(liste, chanson['id'], ecarter, liste, garde, doublon, vrais[1] and not vrais[0])
                ecartes += chanson['id'] not in RATES.chansons
                break
        else:
            gardes.append(chanson['id'])
    return ecartes


def liste_doublons():
    liste = ouvrir_noms()
    lignes = liste.base.execute('SELECT * FROM doublons WHERE garde != 0 ORDER BY a_cote').fetchall()
    for r in lignes:
        avant, garde = en_ligne(json.loads(r['avant'])['ligne']), liste.chanson(r['garde'])
        print(f'  de côté : {os.fsdecode(avant["chemin"])}  ({avant["taille"] / MO:.1f} Mo)')
        print(f'  gardée  : {os.fsdecode(garde["chemin"])}  ({garde["taille"] / MO:.1f} Mo)\n' if garde else '  gardée  : elle n\'est plus là\n')
    print(f'{pluriel(len(lignes), "doublon", "doublons")} dans {DOUBLONS}\nPour tout remettre comme avant :  importer-musique annuler-doublons')


def annuler_doublons():
    """Chaque doublon revient à sa place, et ne sera plus mis de côté."""
    liste, revenus = ouvrir_noms(), 0
    for r in liste.base.execute('SELECT * FROM doublons WHERE garde != 0').fetchall():
        avant, fichier = json.loads(r['avant']), DOUBLONS / r['a_cote']
        if not fichier.is_file():
            continue        # la personne l'a effacé elle-même
        with verrou('musique'):
            garde = liste.chanson(r['garde'])
            origine, tags = avant['garde']
            if garde and str(liste.origine(garde)) != origine and (MUSIQUE / os.fsdecode(garde['chemin'])).is_file():
                renommer(liste, garde, tags, {}, vers=Path(origine).with_suffix(Path(os.fsdecode(garde['chemin'])).suffix), etat=garde['nom'])
            remettre_doublon(liste, r['chanson'], fichier, avant)
            revenus += 1
    print(f'✔ {pluriel(revenus, "doublon est revenu", "doublons sont revenus")} dans la musique.')
    chercher_pochettes()


def remettre_doublon(liste, numero, fichier, avant):
    ligne = en_ligne(avant['ligne'])
    chemin = place_libre(Path(os.fsdecode(ligne['chemin'])))
    (MUSIQUE / chemin).parent.mkdir(parents=True, exist_ok=True)
    os.replace(fichier, MUSIQUE / chemin)
    ligne['chemin'] = os.fsencode(chemin)
    with liste.base:
        for table, valeurs in (('chansons', ligne), ('regroupees', avant['regroupee'] and en_ligne(avant['regroupee']))):
            if valeurs:
                liste.base.execute(f'INSERT OR REPLACE INTO {table} ({", ".join(valeurs)}) VALUES ({", ".join("?" * len(valeurs))})', tuple(valeurs.values()))
        for vue in map(en_ligne, avant['vues']):
            liste.base.execute('UPDATE vues SET chanson=? WHERE cle=? AND chemin=?', (numero, vue['cle'], vue['chemin']))
        liste.base.execute('UPDATE doublons SET garde = 0 WHERE chanson=?', (numero,))


def reprendre_remix(liste):
    """Une seule fois : un remix que l'ancien tri a pris pour l'originale sera repris sur la clé, et gardé à part."""
    if REMIX_REPRIS.exists():
        return
    groupes, a_reprendre = {}, []
    for v in liste.base.execute('SELECT v.cle, v.chemin, v.chanson, c.chemin AS ici FROM vues v JOIN chansons c ON c.id = v.chanson ORDER BY v.chemin').fetchall():
        groupes.setdefault(v['chanson'], []).append(v)
    for numero, vues in groupes.items():
        dit = familles(liste.origine(liste.chanson(numero)).stem)
        if len(vues) > 1:
            a_reprendre += [v for v in vues if familles(Path(os.fsdecode(v['chemin'])).stem) - dit]
    with liste.base:
        liste.base.executemany('DELETE FROM vues WHERE cle=? AND chemin=?', [(v['cle'], v['chemin']) for v in a_reprendre])
        liste.base.executemany('DELETE FROM fichiers WHERE chanson=?', {(v['chanson'],) for v in a_reprendre})
    for v in a_reprendre:
        horodater(DETAILS, f'🎛 remix à reprendre : {os.fsdecode(v["chemin"])}  (pris pour {os.fsdecode(v["ici"])})')
    REMIX_REPRIS.touch()
    if a_reprendre:
        print(f'🎛 {pluriel(len(a_reprendre), "remix avait", "remix avaient")} le même son qu\'une autre chanson. Je les reprendrai la prochaine fois que tu branches ta clé, '
              'et je les garderai à part.', flush=True)


def tout_ranger(photos=''):
    """La seule commande à taper : tout le reste se fait tout seul. Avec « photos », chaque chanson prend aussi l'image de son dossier."""
    ouvrir_noms()
    if photos == 'photos':
        PHOTOS_ACCEPTEES.touch()
    for accepte in (DOUBLES_ACCEPTES, DOUBLONS_ACCEPTES):
        accepte.touch()
    for refuse in (SANS_SOLO, SANS_CORRECTIONS):
        refuse.unlink(missing_ok=True)
    subprocess.run(['sudo', 'systemctl', 'restart', '--no-block', 'importer-musique-noms.service'], check=True)
    print('✔ C\'est parti, et rien ne sera effacé. Tu peux fermer le Terminal : la tour continue toute seule.\n'
          '  Pour voir où c\'est rendu :  importer-musique\n  Quand c\'est fini :  importer-musique bilan')


def annuler_solo():
    liste = ouvrir_noms()
    lignes = [r['chanson'] for r in liste.base.execute('SELECT chanson FROM regroupees')]
    if not lignes:
        raise Refus('Aucune chanson à remettre comme avant.')
    if input(f'{pluriel(len(lignes), "chanson retourne", "chansons retournent")} dans leur dossier d\'avant. Écris OUI pour continuer : ').strip().upper() != 'OUI':
        raise Refus(ANNULE)
    SANS_SOLO.touch()
    for numero in lignes:
        with verrou('musique'):
            chanson = liste.chanson(numero)
            if chanson and (MUSIQUE / os.fsdecode(chanson['chemin'])).is_file() and place() > chanson['taille']:
                sortir(liste, chanson)
    print('✔ C\'est revenu comme avant. Pour les regrouper de nouveau :  importer-musique remettre-solo')


def remettre_solo():
    liste = ouvrir_noms()
    SANS_SOLO.unlink(missing_ok=True)
    regrouper_seules(liste)
    print('✔ C\'est fait.')


# ───────── 6. Les pochettes, avec MusicBrainz et le Cover Art Archive ─────────

class Site:
    """Les demandes à un site, une à la fois. S'il refuse, tout le monde attend de plus en plus longtemps.
    MusicBrainz permet une demande par seconde pour toute la maison, et Jellyfin s'en sert aussi."""
    def __init__(self, ecart):
        self.ecart, self.verrou, self.prochain, self.refus = ecart, threading.Lock(), 0.0, 0

    def attendre(self):
        with self.verrou:
            depart = max(time.monotonic(), self.prochain)
            self.prochain = depart + self.ecart * (1 + bool(self.refus))
        time.sleep(max(0, depart - time.monotonic()))

    def noter(self, refuse):
        with self.verrou:
            self.refus = min(self.refus + 1, 4) if refuse else max(self.refus - 1, 0)
            if refuse:
                self.prochain = max(self.prochain, time.monotonic() + 5 * 2 ** (self.refus - 1))


SITES = {'musicbrainz.org': Site(1.1), 'www.theaudiodb.com': Site(2.1), 'api.deezer.com': Site(0.3)}      # TheAudioDB : 30 demandes par minute


def telecharger(url):
    """Le contenu de l'adresse, ou None s'il n'y a rien là."""
    demande = urllib.request.Request(url, headers={'User-Agent': 'importer-musique/1.0'})
    nom, raison = urllib.parse.urlsplit(url).hostname, ''
    site = None if '/images/' in url else SITES.get(nom)
    for essai in range(4):
        if site:
            site.attendre()
        else:
            time.sleep(5 * essai)
        try:
            with urllib.request.urlopen(demande, timeout=30) as r:
                contenu = r.read(POCHETTE_MAX + 1)
            if site:
                site.noter(refuse=False)
            return contenu if len(contenu) <= POCHETTE_MAX else None
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):
                return None
            raison = f'{urllib.parse.urlsplit(e.url or url).hostname} répond {e.code}'
        except (OSError, http.client.HTTPException) as e:
            raison = f'{nom} : {e}'
        if site:
            site.noter(refuse=True)
    raise SiteMuet(raison)


def telecharger_json(url):
    try:
        reponse = json.loads(telecharger(url) or '{}')
    except ValueError:
        return {}
    return reponse if isinstance(reponse, dict) else {}


def nom_album(album):
    """« Album (Deluxe Edition) [Disc 1] » et « Album (2014) » sont le même album que « Album »."""
    return re.sub(r'[(\[][^)\]]*(deluxe|edition|édition|version|remaster|dis[ck]|cd|explicit|bonus|\d{4})[^)\]]*[)\]]', '', album,
                  flags=re.IGNORECASE).strip()


def choisir_album(groupes, artiste, album):
    """L'album de MusicBrainz, ou None s'il n'y en a pas exactement un qui a ce nom et cet artiste."""
    pareils = [g for g in groupes if g.get('score', 0) >= 90 and simple(nom_album(g.get('title', ''))) == simple(nom_album(album))
               and cle_artiste(''.join(c.get('name', '') + c.get('joinphrase', '') for c in g.get('artist-credit') or [])) == cle_artiste(artiste)]
    albums = [g for g in pareils if g.get('primary-type') == 'Album'] or pareils
    if len(albums) > 1:         # un album et son concert ou sa compilation du même nom
        albums = [g for g in albums if not g.get('secondary-types')]
    return albums[0] if len(albums) == 1 else None


def est_image(contenu):
    return bool(contenu) and contenu.startswith((b'\xff\xd8\xff', b'\x89PNG\r\n\x1a\n'))


def sur_musicbrainz(artiste, album, groupe):
    """Donne (l'image ou None, l'année ou ''). « groupe » : le numéro MusicBrainz de l'album, si la chanson le connaît déjà."""
    annee = ''
    if not NUMERO_MB.fullmatch(groupe):
        texte = ' AND '.join(f'{champ}:"{valeur}"' for champ, valeur in
                             (('releasegroup', re.sub(r'["\\]', ' ', album)), ('artist', re.sub(r'["\\]', ' ', artiste))))
        reponse = telecharger_json(MUSICBRAINZ + '?' + urllib.parse.urlencode({'query': texte, 'fmt': 'json', 'limit': 25}))
        trouve = choisir_album(reponse.get('release-groups') or [], artiste, album) or {}
        groupe, annee = trouve.get('id', ''), trouve.get('first-release-date', '')[:4]
    if not NUMERO_MB.fullmatch(groupe):
        return None, ''
    return telecharger(f'{POCHETTES}{groupe}/front-500'), annee if annee.isdigit() else ''


def cle_compilation(titre):
    """« M.C. Mario Mixdown 2000 » et « Mixdown 2000 », ou « Le Beat 2 » et « Le Beat, Volume 2 », sont la même compilation."""
    texte = re.sub(r'\b([dm]) ([jc])\b', r'\1\2', simple(nom_album(titre)))
    for nom in presentateurs():
        texte = re.sub(rf'\b{cle_presentateur(nom)}( s)?\b( presents?)?', ' ', texte)
    texte = re.sub(r'\b(volume|vol)\b', ' ', texte)
    return ' '.join(ROMAINS.get(mot, mot) for mot in texte.split())


def cle_presentateur(nom):
    return re.sub(r'\b([dm]) ([jc])\b', r'\1\2', simple(nom))


def presentateurs():
    """Les DJ dont le nom est sur des compilations : MusicBrainz les met à leur nom, pas à « Various Artists »."""
    return (lire_artistes() or {}).get('presentateurs', [])


def compilation_sur_musicbrainz(album):
    """L'image, ou None s'il n'y a pas exactement une compilation de ce nom. Un nom sans numéro ni DJ est trop vague : « Party Mix »."""
    cle = cle_compilation(album)
    if len(cle) < 5 or (cle == simple(album) and not re.search(r'\d', cle)):
        return None
    noms = ' OR '.join(f'"{nom}"' for nom in (VARIES, *presentateurs()))
    texte = f'releasegroup:({" AND ".join(mot for mot in cle.split() if len(mot) > 1 or mot.isdigit())}) AND artist:({noms})'
    reponse = telecharger_json(MUSICBRAINZ + '?' + urllib.parse.urlencode({'query': texte, 'fmt': 'json', 'limit': 50}))
    permis = {cle_presentateur(nom) for nom in (VARIES, *presentateurs())}
    pareils = [g.get('id', '') for g in reponse.get('release-groups') or [] if cle_compilation(g.get('title', '')) == cle
               and cle_presentateur(''.join(c.get('name', '') + c.get('joinphrase', '') for c in g.get('artist-credit') or [])) in permis]
    return telecharger(f'{POCHETTES}{pareils[0]}/front-500') if len(pareils) == 1 and NUMERO_MB.fullmatch(pareils[0]) else None


def sur_audiodb(artiste, album):
    """L'image, ou None s'il n'y a pas exactement un album de ce nom. Jellyfin se sert aussi de ce site."""
    reponse = telecharger_json(AUDIODB + '?' + urllib.parse.urlencode({'s': artiste, 'a': album}))
    pareils = [a for a in reponse.get('album') or [] if cle_artiste(a.get('strArtist') or '') == cle_artiste(artiste)
               and simple(nom_album(a.get('strAlbum') or '')) == simple(album)]
    adresse = pareils[0].get('strAlbumThumb') or '' if len(pareils) == 1 else ''
    return telecharger(adresse) if ADRESSE_AUDIODB.fullmatch(adresse) else None


@functools.lru_cache(maxsize=64)
def photo_artiste(artiste):
    """La photo de l'artiste, ou None s'il n'y a pas exactement un artiste de ce nom."""
    reponse = telecharger_json(AUDIODB_ARTISTE + '?' + urllib.parse.urlencode({'s': artiste}))
    pareils = [a for a in reponse.get('artists') or [] if cle_artiste(a.get('strArtist') or '') == cle_artiste(artiste)]
    adresse = pareils[0].get('strArtistThumb') or '' if len(pareils) == 1 else ''
    image = telecharger(adresse) if ADRESSE_AUDIODB.fullmatch(adresse) else None
    return image if est_image(image) else None


def ecritures(artiste):
    """« Captain GQ » s'écrit aussi « Captain G.Q. »."""
    points = re.sub(r'\b[A-Z]{2,4}\b', lambda m: '.'.join(m[0]) + '.', artiste)
    colle = re.sub(r'\b(?:[A-Za-z]\.){2,}', lambda m: m[0].replace('.', ''), artiste)
    return list(dict.fromkeys((artiste, points, colle)))


def cle_titre(titre):
    """« You Got Me (Extended Mix) » et « Papa - Clip Officiel » : seulement « you got me » et « papa »."""
    titre = re.split(r' [-–—|] | \(?(?:ft|feat|featuring)\b', titre, maxsplit=1, flags=re.IGNORECASE)[0]
    return simple(re.sub(r'[(\[].*', '', titre))


def par_chanson(artiste, titres):
    """La pochette d'un disque de cet artiste où se trouve une de ses chansons, ou None. L'artiste et la chanson doivent correspondre tous les deux :
    un autre artiste du même nom n'a pas les mêmes chansons. Une compilation ne compte pas."""
    noms, essayes = ' OR '.join('"' + re.sub(r'["\\]', ' ', nom) + '"' for nom in ecritures(artiste)), set()
    for cle in list(dict.fromkeys(c for c in map(cle_titre, titres) if len(c) >= 4))[:CHANSONS_CHERCHEES]:
        reponse = telecharger_json(ENREGISTREMENTS + '?' + urllib.parse.urlencode({'query': f'recording:"{cle}" AND artist:({noms})', 'fmt': 'json', 'limit': 50}))
        for groupe in disques_de(reponse.get('recordings') or [], artiste, cle):
            if groupe in essayes or len(essayes) >= DISQUES_ESSAYES:
                continue
            essayes.add(groupe)
            image = telecharger(f'{POCHETTES}{groupe}/front-500')
            if est_image(image):
                return image
    return None


def demander_a_deezer(suite):
    reponse = telecharger_json(DEEZER + suite)
    if 'error' in reponse:      # trop de demandes à la fois : à réessayer, ça ne veut pas dire que l'image n'existe pas
        raise SiteMuet('api.deezer.com est occupé')
    return reponse


def sur_deezer(artiste, titres):
    """La pochette du disque où se trouve une de ses chansons, ou None. L'artiste et la chanson doivent correspondre tous les deux."""
    for cle in list(dict.fromkeys(c for c in map(cle_titre, titres) if len(c) >= 4))[:CHANSONS_CHERCHEES]:
        reponse = demander_a_deezer('?' + urllib.parse.urlencode({'q': f'{artiste} {cle}', 'limit': 25}))
        bonnes = [c for c in reponse.get('data') or [] if cle_titre(c.get('title') or '') == cle
                  and cle_artiste((c.get('artist') or {}).get('name') or '') == cle_artiste(artiste)]
        # Le disque qui porte le nom de la chanson d'abord, puis la photo de l'artiste, puis un autre disque : c'est souvent une compilation
        bonnes.sort(key=lambda c: cle_titre((c.get('album') or {}).get('title') or '') != cle)
        for chanson in bonnes:
            disque, photo = chanson.get('album') or {}, (chanson.get('artist') or {}).get('picture_big')
            du_nom = cle_titre(disque.get('title') or '') == cle
            for adresse in (disque.get('cover_big'), photo) if du_nom else (photo, disque.get('cover_big')):
                image = telecharger(adresse) if ADRESSE_DEEZER.fullmatch(adresse or '') else None
                if est_image(image):
                    return image
    return None


def album_sur_deezer(artiste, album):
    """La pochette, ou None s'il n'y a pas d'album de ce nom et de cet artiste. Pour une compilation, le nom du DJ compte aussi."""
    varies = artiste == VARIES
    cle, permis = (cle_compilation(album), {cle_presentateur(n) for n in (*NOMS_VARIES, *presentateurs())}) if varies else (simple(album), set())
    if not cle or varies and (len(cle) < 5 or cle == simple(album) and not re.search(r'\d', cle)):
        return None
    reponse = demander_a_deezer('/album?' + urllib.parse.urlencode({'q': cle if varies else f'{artiste} {album}', 'limit': 25}))
    for a in reponse.get('data') or []:
        nom, titre = (a.get('artist') or {}).get('name') or '', a.get('title') or ''
        pareil = cle_compilation(titre) == cle and cle_presentateur(nom) in permis if varies else simple(nom_album(titre)) == cle and cle_artiste(nom) == cle_artiste(artiste)
        if pareil and ADRESSE_DEEZER.fullmatch(a.get('cover_big') or ''):
            return telecharger(a['cover_big'])
    return None


def disques_de(enregistrements, artiste, cle):
    """Les numéros MusicBrainz des disques de l'artiste qui ont cette chanson, celui qui porte son nom en premier."""
    trouves = {}
    for e in enregistrements:
        noms = ''.join(c.get('name', '') + c.get('joinphrase', '') for c in e.get('artist-credit') or [])
        if cle_titre(e.get('title', '')) != cle or cle_artiste(sans_invite(noms)) != cle_artiste(artiste):
            continue
        for disque in e.get('releases') or []:
            groupe = disque.get('release-group') or {}
            de_varies = any(simple(c.get('name', '')) in NOMS_VARIES for c in disque.get('artist-credit') or [])
            if NUMERO_MB.fullmatch(groupe.get('id', '')) and not de_varies and not groupe.get('secondary-types'):
                trouves.setdefault(groupe['id'], cle_titre(groupe.get('title', '')) != cle)
    return sorted(trouves, key=trouves.get)


def chercher_album(artiste, album, groupe=''):
    """Donne (l'image ou None, l'année ou '', la raison d'un raté ou ''). Un site qui ne répond pas n'empêche pas de demander à l'autre."""
    album = nom_album(album)
    if simple(artiste) in NOMS_VARIES:
        artiste = VARIES
    if not simple(album) or not simple(artiste):
        return None, '', ''
    image, annee, raison = None, '', ''
    try:
        image, annee = sur_musicbrainz(artiste, album, groupe)
        if not est_image(image) and simple(sans_invite(artiste)) not in ('', simple(artiste)):
            artiste = sans_invite(artiste)
            image, annee = sur_musicbrainz(artiste, album, '')
        if not est_image(image) and artiste == VARIES:
            image = compilation_sur_musicbrainz(album)
    except SiteMuet as e:
        raison = str(e)
    if not est_image(image):
        try:
            image = sur_audiodb(artiste, album)
            if not est_image(image):
                image = album_sur_deezer(artiste, album)
        except SiteMuet as e:
            raison = raison or str(e)
    return (image, annee, '') if est_image(image) else (None, annee, raison)


def ouvrir_tags(fichier):
    import mutagen      # seulement ici : le reste marche sans lui
    try:
        return mutagen.File(fichier)
    except mutagen.MutagenError:
        return None


def somme_image(image):
    return hashlib.sha256(image).hexdigest()


def pochette_de(fichier):
    """La vraie image déjà dans la chanson, ou None. Un logo mis par mettre-photos ne compte pas."""
    image = image_dans(fichier)
    return None if image and LOGOS.is_file() and somme_image(image) in LOGOS.read_text().split() else image


def image_dans(fichier):
    f = ouvrir_tags(fichier)
    sorte = type(f).__name__
    images = []
    if sorte == 'MP3' and f.tags:
        images = [a.data for a in f.tags.getall('APIC')]
    elif sorte == 'FLAC':
        images = [i.data for i in f.pictures]
    elif sorte == 'MP4' and f.tags:
        images = [bytes(i) for i in f.tags.get('covr', [])]
    elif sorte in ('OggVorbis', 'OggOpus') and f.tags:
        from mutagen.flac import Picture
        images = [Picture(base64.b64decode(i)).data for i in f.tags.get('metadata_block_picture', [])]
    return next((i for i in images if est_image(i)), None)


def mettre_pochette(fichier, image):
    """Vrai si l'image a été ajoutée. Le son ne change pas. Le WAV, le WMA et quelques autres sont laissés comme ils sont."""
    from mutagen.flac import Picture
    from mutagen.id3 import APIC
    from mutagen.mp4 import MP4Cover
    f = ouvrir_tags(fichier)
    sorte, png = type(f).__name__, image.startswith(b'\x89PNG')
    if sorte not in ('MP3', 'FLAC', 'MP4', 'OggVorbis', 'OggOpus'):
        return False
    if f.tags is None:
        f.add_tags()
    mime = 'image/png' if png else 'image/jpeg'
    if sorte == 'MP3':
        f.tags.delall('APIC')
        f.tags.add(APIC(encoding=0, mime=mime, type=3, desc='', data=image))
    elif sorte == 'MP4':
        f.tags['covr'] = [MP4Cover(image, MP4Cover.FORMAT_PNG if png else MP4Cover.FORMAT_JPEG)]
    else:
        photo = Picture()
        photo.data, photo.type, photo.mime = image, 3, mime
        if sorte == 'FLAC':
            f.clear_pictures()
            f.add_picture(photo)
        else:
            f.tags['metadata_block_picture'] = [base64.b64encode(photo.write()).decode('ascii')]
    f.save()
    return True


def enlever_image(fichier):
    f = ouvrir_tags(fichier)
    sorte = type(f).__name__
    if sorte == 'MP3' and f.tags:
        f.tags.delall('APIC')
    elif sorte == 'FLAC':
        f.clear_pictures()
    elif sorte in ('MP4', 'OggVorbis', 'OggOpus') and f.tags:
        f.tags.pop('covr' if sorte == 'MP4' else 'metadata_block_picture', None)
    else:
        return False
    f.save()
    return True


def illustrer(liste, chanson, image):
    """Ajoute l'image dans une copie, puis elle prend la place de la chanson. Sans image, enlève celle qui y est."""
    fichier = MUSIQUE / os.fsdecode(chanson['chemin'])
    with verrou('musique'), tempfile.TemporaryDirectory(dir=IMPORT, prefix='nom-') as dossier:
        if not fichier.exists() or place() < fichier.stat().st_size:
            return False
        copie = Path(dossier, 'copie' + fichier.suffix)
        shutil.copyfile(fichier, copie)
        if not (mettre_pochette(copie, image) if image else enlever_image(copie)):
            return False
        os.replace(copie, fichier)
        s = fichier.stat()
        with liste.base:
            liste.base.execute('UPDATE chansons SET taille=?, date=? WHERE id=?', (s.st_size, s.st_mtime_ns, chanson['id']))
    return True


def albums_de_la_tour(liste):
    """{dossier « Artiste/Album » : ses chansons}"""
    albums = {}
    for r in liste.base.execute('SELECT id, chemin FROM chansons ORDER BY chemin').fetchall():
        dossier = dossier_album(r['chemin'])
        if dossier.count(b'/') == 1 and not dossier.startswith(os.fsencode(A_TRIER)):
            albums.setdefault(dossier, []).append(r)
    return albums


def a_une_pochette(dossier):
    """Une vraie image dans le dossier, pas celle que je mets quand je n'ai rien trouvé."""
    return any(f.read_bytes() not in (dessin('album'), dessin('mix')) for f in (MUSIQUE / os.fsdecode(dossier)).glob('cover.*'))


def trouver_photo(dossier, images, titres):
    """Pour un dossier d'artiste : sa photo, sinon l'image d'une de ses chansons, sinon la pochette d'un de ses disques."""
    if dossier == os.fsencode(f'{HUMOUR}/{HUMOUR}'):
        return {}, dessin('humour') or None, '', ''
    if a_une_pochette(dossier):
        return {}, next((MUSIQUE / os.fsdecode(dossier)).glob('cover.*')).read_bytes(), '', ''
    try:
        photo, raison = photo_artiste(Path(os.fsdecode(dossier)).parts[0]), ''
    except SiteMuet as e:
        photo, raison = None, str(e)
    photo = photo or (None if raison else next((i for i in images.values() if i), None))
    for chercher in (par_chanson, sur_deezer):       # un site qui ne répond pas n'empêche pas de demander à l'autre
        if not photo:
            try:
                photo = chercher(Path(os.fsdecode(dossier)).parts[0], titres)
            except SiteMuet as e:
                raison = raison or str(e)
    return {}, photo, '', '' if photo else raison        # l'image de chaque chanson reste la sienne


def trouver_sans_arreter(dossier, chansons, d_artiste):
    try:
        return trouver_pochette(dossier, chansons, d_artiste)
    except Exception as e:      # une chanson abîmée ou une réponse bizarre d'un site
        horodater(DETAILS, f'⚠ pochette laissée de côté ({type(e).__name__} : {e}) : {os.fsdecode(dossier)}')
        return {}, None, '', ''


def trouver_pochette(dossier, chansons, d_artiste=False):
    """Donne ({chanson : son image ou None}, l'image de l'album ou None, l'année ou '', la raison d'un raté ou ''). N'écrit rien."""
    fichiers = {r['id']: MUSIQUE / os.fsdecode(r['chemin']) for r in chansons}
    images = {numero: pochette_de(f) for numero, f in fichiers.items() if f.exists()}
    if d_artiste:
        tags = {numero: tags_du_fichier(f) for numero, f in fichiers.items() if f.exists()}
        return trouver_photo(dossier, images, [t.get('title') or PISTE.sub('', fichiers[n].stem, count=1) for n, t in tags.items()])
    image = next((i for i in images.values() if i), None)
    if image or not images:
        return images, image, '', ''
    artiste, album = Path(os.fsdecode(dossier)).parts
    tags = tags_du_fichier(fichiers[next(iter(images))])
    if artiste != VARIES:
        artiste = tags.get('album_artist') or tags.get('artist') or artiste
    return images, *chercher_album(artiste, tags.get('album') or album, tags.get('musicbrainz_releasegroupid', ''))


def poser_pochette(liste, dossier, chansons, images, image):
    """Met l'image dans les chansons qui n'en ont pas, et à côté. Vrai si l'album n'en avait aucune."""
    for r in chansons:
        if r['id'] in images and not images[r['id']]:
            RATES.tenter(liste, r['id'], illustrer, liste, r, image)
    poser_cover(dossier, image)
    return not any(images.values())


def poser_cover(dossier, image):
    dossier = MUSIQUE / os.fsdecode(dossier)
    with verrou('musique'):
        if image and dossier.is_dir() and not a_une_pochette(os.fsencode(dossier.relative_to(MUSIQUE))):     # l'album a pu changer de nom pendant la recherche
            remplacer_cover(dossier, image)


def remplacer_cover(dossier, image):
    """Vrai si l'image a changé."""
    nom = 'cover.png' if image.startswith(b'\x89PNG') else 'cover.jpg'
    vieilles = list(dossier.glob('cover.*'))
    if not dossier.is_dir() or [v.name for v in vieilles] == [nom] and vieilles[0].read_bytes() == image:
        return False
    poser_fichier(dossier / nom, image)
    for vieille in vieilles:
        if vieille.name != nom:
            vieille.unlink()
    return True


def dessin_par_defaut():
    """L'image de la personne quand rien n'a été trouvé, sinon le disque gris."""
    return dessin('mix') or dessin('album')


def changer_dessins(liste):
    """Les dossiers sans vraie pochette passent du disque gris à l'image de la personne, même si un site ne répond pas."""
    for r in liste.base.execute('SELECT dossier FROM albums WHERE pochette IS NOT 1').fetchall():
        dossier = MUSIQUE / os.fsdecode(r['dossier'])
        if dossier.is_dir() and any(dossier.glob('cover.*')):
            poser_cover(r['dossier'], dessin_par_defaut())


def poser_dessin(dossier):
    """Rien trouvé pour l'album : la photo de l'artiste, sinon mon dessin. Une vraie pochette le remplacera si elle est trouvée un jour."""
    artiste = Path(os.fsdecode(dossier)).parts[0]
    try:
        photo = None if simple(artiste) in NOMS_VARIES else photo_artiste(sans_invite(artiste))
    except SiteMuet:
        photo = None
    poser_cover(dossier, photo or dessin_par_defaut())


def dossiers_d_artistes(liste):
    return {os.fsencode('/'.join(d)) for d in plan_des_albums(liste).values() if isinstance(d, DossierArtiste)}


def pochettes_choisies():
    """{(artiste, album) simplifiés : le fichier de l'image}"""
    try:
        choix = json.loads((DESSINS / 'pochettes' / 'choix.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}
    return {cle_dossier(dossier): DESSINS / 'pochettes' / nom for dossier, nom in choix.items()}


def cle_dossier(dossier):
    return tuple(map(simple, dossier.split('/')))


def mettre_pochettes_choisies(liste):
    """Les images choisies par la personne passent avant toutes les autres. Dans un dossier d'artiste, « Humour » et « À identifier », chaque chanson garde la sienne."""
    choix = pochettes_choisies()
    d_artiste, mises = dossiers_d_artistes(liste), 0
    for dossier, chansons in albums_de_la_tour(liste).items():
        fichier = choix.get(cle_dossier(os.fsdecode(dossier)))
        image = fichier.read_bytes() if fichier and fichier.is_file() else None
        if not est_image(image):
            continue
        a_part = dossier in d_artiste or Path(os.fsdecode(dossier)).parts[0] in (HUMOUR, A_IDENTIFIER)       # une piste identifiée plus tard partirait avec la mauvaise image
        for r in chansons if not a_part else ():
            chanson = MUSIQUE / os.fsdecode(r['chemin'])
            if chanson.exists() and not pochette_de(chanson):       # les autres la prennent avec mettre-photos, qui garde l'ancienne
                RATES.tenter(liste, r['id'], illustrer, liste, r, image)
        with verrou('musique'):
            mises += remplacer_cover(MUSIQUE / os.fsdecode(dossier), image)
        with liste.base:
            annee = liste.base.execute('SELECT annee FROM albums WHERE dossier=?', (dossier,)).fetchone()
            liste.base.execute('INSERT OR REPLACE INTO albums VALUES (?,?,?,?)', (dossier, len(chansons), annee['annee'] if annee else '', True))
    if mises:
        print(f'🖼 {pluriel(mises, "pochette choisie par toi mise", "pochettes choisies par toi mises")}.', flush=True)


def albums_a_illustrer(liste, essayes):
    faits = {r['dossier']: r['chansons'] for r in liste.base.execute('SELECT dossier, chansons FROM albums WHERE pochette IS NOT NULL')}
    return [(d, c) for d, c in albums_de_la_tour(liste).items() if len(c) != essayes.get(d)
            and (len(c) != faits.get(d) or not any((MUSIQUE / os.fsdecode(d)).glob('cover.*')))       # un dossier vidé puis rempli a perdu son image
            and not a_mon_image(d)]


def a_mon_image(dossier):
    """L'image de la personne est déjà là : c'est son choix, on ne cherche plus. Une image dans choix.json la remplace."""
    return bool(dessin('mix')) and any(f.read_bytes() == dessin('mix') for f in (MUSIQUE / os.fsdecode(dossier)).glob('cover.*'))


def illustrer_tout(liste, essayes):
    """« essayes » : les albums déjà regardés cette fois-ci, même ratés. Donne les ratés et la raison."""
    albums = albums_a_illustrer(liste, essayes)
    essayes.update((d, len(c)) for d, c in albums)
    print(f'🖼 Je regarde les pochettes de {pluriel(len(albums), "album", "albums")}…', flush=True)
    d_artiste = dossiers_d_artistes(liste)
    ajoutees, rates, raison = illustrer_albums(liste, albums, 'Pochettes', d_artiste)
    print(f'✔ Pochettes : {pluriel(ajoutees, "trouvée", "trouvées")} sur Internet.', flush=True)
    return [d for d, _ in rates], raison


def montrer_bilan():
    """Ce que Jellyfin devrait montrer : les albums avec une image dans leur dossier, et ce qui n'est pas encore propre."""
    liste = ouvrir_noms()
    albums, plan = albums_de_la_tour(liste), plan_des_albums(liste)
    regardes = {r['dossier'] for r in liste.base.execute('SELECT dossier FROM albums WHERE pochette IS NOT NULL')}
    sans = [os.fsdecode(d) for d in albums if not a_une_pochette(d)]
    introuvables = [d for d in sans if os.fsencode(d) in regardes or a_mon_image(d)]
    seuls = [os.fsdecode(d) for d, chansons in albums.items() if len(chansons) == 1]
    for titre, lignes in (('Albums sans pochette trouvée', introuvables), ('Albums d\'une seule chanson', seuls)):
        if lignes:
            print(f'{titre} :', *(f'  {ligne}' for ligne in lignes), '', sep='\n')
    print(f'💿 {pluriel(len(albums), "album", "albums")}, dont {len(albums) - len(sans)} avec une pochette, {len(introuvables)} sans pochette trouvée '
          f'et {len(sans) - len(introuvables)} pas encore cherchées.\n'
          f'🎵 {pluriel(sum(c is None for c in plan.values()), "chanson", "chansons")} dans « {SOLO} », {pluriel(len(seuls), "album", "albums")} d\'une seule chanson, '
          f'{pluriel(len(doubles_a_voir(liste, plan)), "album", "albums")} en double.')
    _, a_voir = spectacles(liste)
    if a_voir:
        print('🎭 Longs fichiers à regarder (humour ou musique?) :', *(f'  {os.fsdecode(r["chemin"])}' for r in a_voir), sep='\n')
    noms = []
    for r in liste.base.execute('SELECT * FROM chansons').fetchall():
        artiste, titre = liste.nom_lu(r)
        mots = mots_du_nom(titre or PISTE.sub('', liste.origine(r).stem, count=1))      # le nom du fichier compte comme un titre, pas « Piste 01 »
        connue = liste.origine(r).parts[0] != A_IDENTIFIER
        noms.append((connue and artiste, connue and bool(artiste and titre or not all(m.isdigit() or m in MOTS_SANS_NOM for m in mots))))
    a_cote = liste.base.execute('SELECT count(*) FROM doublons WHERE garde != 0').fetchone()[0]
    print(f'🏷 {sum(not t for _, t in noms)} sans titre, {sum(not a for a, _ in noms)} sans artiste.\n'
          f'🗂 {pluriel(a_cote, "doublon mis de côté, rien n\'est effacé", "doublons mis de côté, rien n\'est effacé")}. La liste :  importer-musique liste-doublons')


def illustrer_albums(liste, albums, texte, d_artiste):
    """Donne (le nombre de pochettes trouvées, les albums ratés, la dernière raison). Un raté n'arrête pas les autres."""
    avancement, ajoutees, rates, derniere, de_suite, fait = Avancement(texte), 0, [], '', 0, 0
    with concurrent.futures.ThreadPoolExecutor(EN_MEME_TEMPS) as equipe:
        for debut in range(0, len(albums), EN_MEME_TEMPS * 4):
            groupe = albums[debut:debut + EN_MEME_TEMPS * 4]
            for (dossier, chansons), (images, image, annee, raison) in zip(groupe, equipe.map(lambda a: trouver_sans_arreter(*a, a[0] in d_artiste), groupe)):
                fait += 1
                if raison:
                    rates.append((dossier, chansons))
                    derniere, de_suite = raison, de_suite + 1
                    continue
                de_suite = 0
                if image:
                    ajoutees += poser_pochette(liste, dossier, chansons, images, image)
                else:
                    poser_dessin(dossier)
                with liste.base:
                    liste.base.execute('INSERT OR REPLACE INTO albums VALUES (?,?,?,?)', (dossier, len(chansons), annee, bool(image)))
                avancement.montrer(fait, len(albums))
            if de_suite >= RATES_MAX:       # le site est en panne : inutile d'insister toute la nuit
                return ajoutees, rates + albums[fait:], derniere
    return ajoutees, rates, derniere


def completer():
    preparer()
    rates, raison, attentes = {}, '', iter(NOUVEL_ESSAI)
    with verrou('musique'):
        nettoyer('nom')
        liste, essayes = Liste(), {}
        liste.mettre_a_jour()       # une panne a pu couper un déplacement
    ecrire_noms_acceptes(liste)
    if not IMAGES_CHERCHEES.exists():     # les albums cherchés avant que je sache chercher par chanson
        with liste.base:
            liste.base.execute('UPDATE albums SET pochette=NULL WHERE pochette=0')
        IMAGES_CHERCHEES.touch()
    while True:
        ranger_rebassees(liste)
        classer_par_dossiers(liste)
        corriger_noms(liste)
        reprendre_remix(liste)
        ecarter_doublons(liste)
        regrouper_seules(liste)
        with verrou('musique'):
            rendre_images()
        mettre_pochettes_choisies(liste)
        changer_dessins(liste)
        if albums_a_illustrer(liste, essayes):
            nouveaux, pourquoi = illustrer_tout(liste, essayes)     # des noms ont pu changer pendant ce temps : on regarde encore après
            rates, raison = {**rates, **dict.fromkeys(nouveaux)}, pourquoi or raison
            continue
        minutes = next(attentes, None) if rates else None
        if not minutes:
            break
        verifier_pochettes(liste)       # pendant que le site se repose
        print(f'⏳ {pluriel(len(rates), "album", "albums")} à réessayer, un site ne répondait pas ({raison}). Je réessaie tout seul dans {minutes} min.', flush=True)
        time.sleep(60 * minutes)
        for dossier in rates:
            essayes.pop(dossier, None)
        rates = {}
    for dossier in rates:       # le site n'a pas répondu : une image simple en attendant la prochaine fois
        poser_dessin(dossier)
    verifier_pochettes(liste)
    if PHOTOS_ACCEPTEES.exists():
        mettre_photos(liste)
    if RATES.chansons:
        print(f'⚠ {pluriel(len(RATES.chansons), "chanson pose problème et reste", "chansons posent problème et restent")} où elles étaient, rien n\'est perdu. '
              'La liste :  importer-musique details', flush=True)
    print('🎉 Tout est rangé. Pour le résumé :  importer-musique bilan', flush=True)
    if rates:
        print(f'⚠ {pluriel(len(rates), "album", "albums")} sans réponse ({raison}). Je réessaierai la prochaine fois.', flush=True)
    incompletes = len(a_reconnaitre(liste))
    if incompletes and liste.en_attente(1)[1] == 0:
        print(f'🏷 Il manque le titre, l\'artiste ou l\'album de {pluriel(incompletes, "chanson", "chansons")}. '
              'Pour que je les reconnaisse au son :  importer-musique reconnaitre', flush=True)


# ───────── La même image dans toutes les chansons d'un dossier ─────────

def convertir_image(image, *options):
    """L'image passée dans ffmpeg, ou None. Seulement du JPEG ou du PNG : rien d'autre n'est ouvert."""
    format_ = 'png_pipe' if image.startswith(b'\x89PNG') else 'jpeg_pipe'
    try:
        r = subprocess.run(['ffmpeg', '-v', 'error', '-protocol_whitelist', 'pipe', '-f', format_, '-i', 'pipe:0', '-frames:v', '1', *options, 'pipe:1'],
                           input=image, capture_output=True, timeout=60)
    except subprocess.TimeoutExpired:
        return None
    return r.stdout if r.returncode == 0 else None


def petite_image(image):
    """Un JPEG simple d'au plus 500 pixels : certaines radios de char n'affichent ni le PNG, ni les grosses images."""
    cote = f'min({PHOTO_MAX}\\,'
    return convertir_image(image, '-vf', f"scale=w='{cote}iw)':h='{cote}ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
                           '-pix_fmt', 'yuvj420p', '-c:v', 'mjpeg', '-q:v', '3', '-map_metadata', '-1', '-f', 'image2pipe')


def de_video(image):
    """Vrai pour une image de vidéo : elle n'est pas carrée, ou elle a des bandes noires en haut et en bas."""
    taille = 32
    gris = convertir_image(image, '-vf', f'scale={taille}:{taille},format=gray', '-f', 'rawvideo') or b''
    forme = re.match(rb'P5\s+(\d+)\s+(\d+)', convertir_image(image, '-vf', 'format=gray', '-c:v', 'pgm', '-f', 'image2pipe') or b'')
    if len(gris) != taille * taille or not forme:
        return False
    large, haut = map(int, forme.groups())
    bandes, milieu = gris[:taille * 3] + gris[-taille * 3:], gris[taille * 10:taille * 22]
    return not 0.87 < large / haut < 1.15 or max(bandes) < 24 and sum(milieu) > 40 * len(milieu)


def empreinte_image(image):
    """64 bits qui se ressemblent quand les images se ressemblent, peu importe leur taille."""
    gris = convertir_image(image, '-vf', 'scale=9:8:flags=area,format=gray', '-f', 'rawvideo') or b''
    return sum((gris[9 * y + x] > gris[9 * y + x + 1]) << (8 * y + x) for y in range(8) for x in range(8)) if len(gris) == 72 else None


def pareilles(a, b):
    a, b = empreinte_image(a), empreinte_image(b)
    return a is not None and b is not None and (a ^ b).bit_count() <= IMAGE_DIFFERENTE


def chercher_mieux(dossier, chansons, d_artiste, partout=True):
    """La pochette officielle d'un album, ou la photo d'un artiste, ou None. Sans « partout », seulement sur Deezer, qui répond vite. Peut lever SiteMuet."""
    artiste, album = Path(os.fsdecode(dossier)).parts
    if d_artiste:
        titres = [PISTE.sub('', Path(os.fsdecode(r['chemin'])).stem, count=1) for r in chansons]
        return photo_artiste(artiste) or par_chanson(artiste, titres) or sur_deezer(artiste, titres)
    image = album_sur_deezer(VARIES if simple(artiste) in NOMS_VARIES else artiste, nom_album(album))
    if est_image(image) or not partout:
        return image
    image, _, raison = chercher_album(artiste, album)
    if raison:
        raise SiteMuet(raison)
    return image


def pourquoi_douter(image, chansons, d_artiste):
    """« video », ou « melange » quand chaque chanson de l'album a sa propre image : celle du dossier vient alors d'une seule chanson."""
    if de_video(image):
        return 'video'
    if d_artiste:
        return ''
    images = {somme_image(i): i for i in filter(None, (pochette_de(MUSIQUE / os.fsdecode(r['chemin'])) for r in chansons))}
    images.pop(somme_image(image), None)
    return 'melange' if any(not pareilles(image, i) for i in images.values()) else ''


def lire_vues():
    try:
        return json.loads(PHOTOS_VUES.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def etat_cover(cover):
    s = cover.stat()
    return [s.st_size, s.st_mtime_ns]


def verifier_cover(dossier, chansons, cover, d_artiste):
    """Donne le verdict pour cette pochette : « bonne », « changee », ou la raison du doute. Peut lever SiteMuet."""
    image, nom = cover.read_bytes(), os.fsdecode(dossier)
    doute = pourquoi_douter(image, chansons, d_artiste)
    if d_artiste and not doute:
        return 'bonne'
    try:
        officielle = chercher_mieux(dossier, chansons, d_artiste, partout=bool(doute))
    except SiteMuet:
        if not doute:
            raise
        officielle = None       # la personne la voit dans sa liste, au lieu d'attendre le site à chaque rangement
    if not est_image(officielle):
        return doute or 'bonne'
    if pareilles(image, officielle):
        return 'bonne'
    if not doute:       # elle est carrée et la même dans toutes les chansons : peut-être une autre édition. La personne décide
        return 'differente'
    garder_image(image)
    with verrou('musique'):
        if not (MUSIQUE / nom).is_dir():
            return doute
        remplacer_cover(MUSIQUE / nom, officielle)
    horodater(DETAILS, f'🖼 pochette remplacée : {nom}  (avant : {somme_image(image)})')
    return 'changee'


def verifier_pochettes(liste):
    """Les mauvaises pochettes sont remplacées si l'officielle est trouvée. Les autres doutes sont notés pour la personne. Chaque pochette est regardée une fois."""
    avant, vues, d_artiste, choisies = lire_vues(), {}, dossiers_d_artistes(liste), pochettes_choisies()
    albums, avancement, changees, de_suite = albums_de_la_tour(liste), Avancement('Vérification des pochettes'), 0, 0
    regardees = 0
    for i, (dossier, chansons) in enumerate(albums.items()):
        avancement.montrer(i, len(albums))
        nom = os.fsdecode(dossier)
        cover = next((MUSIQUE / nom).glob('cover.*'), None)
        if not cover or cle_dossier(nom) in choisies or cle_dossier(nom)[0] in (simple(HUMOUR), simple(A_IDENTIFIER)) or not a_une_pochette(dossier):
            continue
        if avant.get(nom, [])[:2] == etat_cover(cover):
            vues[nom] = avant[nom]
            continue
        if de_suite >= RATES_MAX:       # un site est en panne : les autres seront regardées la prochaine fois
            continue
        try:
            verdict, de_suite = verifier_cover(dossier, chansons, cover, dossier in d_artiste), 0
        except SiteMuet:
            de_suite += 1
            continue
        except Exception as e:      # une chanson abîmée ou une réponse bizarre d'un site
            horodater(DETAILS, f'⚠ pochette pas vérifiée ({type(e).__name__} : {e}) : {nom}')
            continue
        changees += verdict == 'changee'
        cover = next((MUSIQUE / nom).glob('cover.*'), None)
        if cover:
            vues[nom] = [*etat_cover(cover), verdict]
        regardees += 1
        if regardees % 10 == 0:     # une panne de courant ne fait presque rien recommencer
            noter_vues({**avant, **vues})
    noter_vues(vues)
    if changees:
        print(f'🖼 {pluriel(changees, "mauvaise pochette remplacée", "mauvaises pochettes remplacées")} par la vraie.', flush=True)
    douteuses = sum(v[2] in DOUTES for v in vues.values())
    if changees or douteuses:
        print(f'❓ {pluriel(douteuses, "pochette à vérifier", "pochettes à vérifier")}. La liste :  importer-musique photos-a-voir', flush=True)


def noter_vues(vues):
    noter_json(PHOTOS_VUES, vues)


def photos_a_voir():
    ouvrir_noms()
    vues = {nom: v[2] for nom, v in sorted(lire_vues().items()) if (MUSIQUE / nom).is_dir()}
    for verdict, titre in {**DOUTES, 'changee': '🖼 Changées pour la vraie pochette (l\'ancienne est gardée)'}.items():
        noms = [n for n, v in vues.items() if v == verdict]
        if noms:
            print(f'{titre} :', *(f'  {n}' for n in noms), '', sep='\n')
    if not any(v in (*DOUTES, 'changee') for v in vues.values()):
        print('Aucune pochette à vérifier.')


def garder_image(image):
    """Une image d'avant, gardée une seule fois même si toutes les chansons d'un album ont la même."""
    nom = somme_image(image)
    PHOTOS_AVANT.mkdir(exist_ok=True)
    poser_fichier(PHOTOS_AVANT / nom, image)
    return nom


def mettre_photo(liste, chanson, petite, mise):
    """Vrai si la chanson a pris l'image. Celle d'avant est gardée, seulement la première fois."""
    fichier = MUSIQUE / os.fsdecode(chanson['chemin'])
    ancienne = image_dans(fichier)
    if somme_image(ancienne or b'') != mise:
        if place() < 2 * len(ancienne or b''):
            return False
        with liste.base:
            liste.base.execute('INSERT OR IGNORE INTO photos VALUES (?,?,NULL,NULL)', (chanson['id'], garder_image(ancienne) if ancienne else ''))
        liste.graver()
        if not illustrer(liste, chanson, petite):
            return False
    with liste.base:
        liste.base.execute('INSERT INTO photos VALUES (?,?,?,?) ON CONFLICT(chanson) DO UPDATE SET mise=excluded.mise, date=excluded.date',
                           (chanson['id'], mise, mise, liste.chanson(chanson['id'])['date']))
    return True


def mettre_photos(liste):
    """Toutes les chansons d'un dossier prennent l'image de son cover.jpg, y compris dans « Solo ». Le son ne change pas."""
    deja = {r['chanson']: (r['mise'], r['date']) for r in liste.base.execute('SELECT * FROM photos')}
    logos = {dessin(n) for n in ('album', 'mix', 'solo', 'rebassed', 'humour')}
    logos |= {f.read_bytes() for cle, f in pochettes_choisies().items() if cle[0] in (simple(HUMOUR), simple(A_IDENTIFIER)) and f.is_file()}
    chansons = [r for r in liste.base.execute('SELECT id, chemin, date FROM chansons ORDER BY chemin').fetchall() if not r['chemin'].startswith(os.fsencode(A_TRIER))]
    avancement, images, mises, sans = Avancement('Photo dans chaque chanson'), {}, 0, 0
    for i, r in enumerate(chansons):
        avancement.montrer(i, len(chansons))
        dossier = dossier_album(r['chemin'])
        if dossier not in images:
            cover = next((MUSIQUE / os.fsdecode(dossier)).glob('cover.*'), None)
            image = cover.read_bytes() if cover else b''
            petite = petite_image(image) if est_image(image) else None
            images = {dossier: (petite, somme_image(petite) if petite else '')}     # une seule à la fois dans la mémoire
            if petite and image in logos:
                noter_logo(images[dossier][1])
        petite, mise = images[dossier]
        if petite and deja.get(r['id']) != (mise, r['date']) and (MUSIQUE / os.fsdecode(r['chemin'])).is_file():
            faite = RATES.tenter(liste, r['id'], mettre_photo, liste, r, petite, mise)
            mises, sans = mises + bool(faite), sans + (faite is False)
    if mises:
        print(f'🖼 {pluriel(mises, "chanson a", "chansons ont")} maintenant la photo de leur dossier. Pour revenir en arrière :  importer-musique annuler-photos', flush=True)
    if sans:
        print(f'⚠ {pluriel(sans, "chanson ne peut pas", "chansons ne peuvent pas")} garder une image (WAV, WMA…), ou il manque de place.', flush=True)


def noter_logo(numero):
    if not LOGOS.is_file() or numero not in LOGOS.read_text().split():
        with open(LOGOS, 'a', encoding='utf-8') as f:
            f.write(numero + '\n')


def demander_photos():
    ouvrir_noms()
    print('Toutes les chansons vont prendre la photo du cover.jpg de leur dossier. Les anciennes images sont gardées, et le son ne change pas.')
    if input('Écris OUI pour continuer : ').strip().upper() != 'OUI':
        raise Refus(ANNULE)
    PHOTOS_ACCEPTEES.touch()
    subprocess.run(['sudo', 'systemctl', 'restart', '--no-block', 'importer-musique-noms.service'], check=True)
    print('✔ C\'est parti. Tu peux fermer le Terminal. Pour voir où c\'est rendu :  importer-musique')


def annuler_photos():
    """Chaque chanson reprend l'image qu'elle avait, ou aucune."""
    liste = ouvrir_noms()
    if service_actif('importer-musique*.service'):
        raise Refus('❌ La tour travaille encore sur ta musique. Tape « importer-musique » pour voir où c\'est rendu, et recommence après.')
    PHOTOS_ACCEPTEES.unlink(missing_ok=True)
    lignes = liste.base.execute('SELECT c.*, p.avant FROM photos p JOIN chansons c ON c.id = p.chanson ORDER BY c.chemin').fetchall()
    avancement, faites = Avancement('Anciennes images'), 0
    for i, r in enumerate(lignes):
        avancement.montrer(i, len(lignes))
        ancienne = (PHOTOS_AVANT / r['avant']).read_bytes() if r['avant'] else None
        if RATES.tenter(liste, r['id'], illustrer, liste, r, ancienne):
            with liste.base:
                liste.base.execute('DELETE FROM photos WHERE chanson=?', (r['id'],))
            faites += 1
    print(f'✔ {pluriel(faites, "chanson a repris", "chansons ont repris")} son ancienne image.' if faites < 2 else f'✔ {faites} chansons ont repris leur ancienne image.')


# ───────── 7. La clé pareille à la tour ─────────

COTE = (SOLO, REBASSED, HUMOUR, A_IDENTIFIER)      # ces dossiers restent à côté de « Albums » et « Artistes »
TEMP_CLE = '.importer-musique.tmp'
# L'icône d'un dossier du Mac s'appelle « Icon\r ». Sur une clé ExFAT ou FAT32, Linux lit « Icon\uf00d »
VIEUX_RESTES = re.compile(r'(cover|folder|albumart.*)\.(jpe?g|png)|icon[\r\uf00d]|\.ds_store|\._.*|\.pochette\..*|thumbs\.db|desktop\.ini', re.IGNORECASE)


class Illisible(Exception):
    """Une chanson que la tour n'arrive pas à relire : la clé garde la sienne."""


def meme_nom(chemin):
    """Pour savoir si deux noms sont le même fichier sur une clé, où les majuscules ne comptent pas."""
    return unicodedata.normalize('NFC', os.fsdecode(chemin)).casefold()


def dossiers_de_la_cle(liste, chansons):
    """{dossier de la tour : son dossier sur la clé}, comme « Albums/Discovery (2001) » pour « Daft Punk/Discovery »."""
    annees = {r['dossier']: r['annee'] for r in liste.base.execute('SELECT dossier, annee FROM albums')}
    plan, contenu, titres = plan_des_albums(liste), {}, {}
    for c in chansons:
        contenu.setdefault(dossier_album(c['chemin']), []).append(c)
    voulus = {}
    for dossier in contenu:
        parties = Path(os.fsdecode(dossier)).parts
        if len(parties) < 2 or parties[0] in COTE:
            voulus[dossier] = parties[0] if parties and parties[0] in COTE else SOLO
        else:
            titres.setdefault(meme_nom(parties[-1]), set()).add(dossier)
    pris = set()
    for dossier in sorted(contenu.keys() - voulus.keys()):
        artiste, *_, nom = Path(os.fsdecode(dossier)).parts
        seules = sum(isinstance(plan.get(c['id']), DossierArtiste) for c in contenu[dossier])
        if 2 * seules > len(contenu[dossier]):
            groupe, nom = ARTISTES, nom.removesuffix(' (solo)')
        else:
            groupe = ALBUMS
            if len(titres[meme_nom(nom)]) > 1 and simple(artiste) not in NOMS_VARIES:
                nom = f'{nom} - {artiste}'
            tags = liste.tags(contenu[dossier][0]) if simple(artiste) not in NOMS_VARIES else {}
            annee = re.match(r'\d{4}', tags.get('date') or tags.get('year') or '') if tags else None
            annee = annee.group() if annee else tags and annees.get(dossier)
            if annee and not re.search(r'\(\d{4}\)$', nom):
                nom = f'{nom} ({annee})'
        voulus[dossier] = sans_pareil(f'{groupe}/{nom_de_fichier(nom)}', pris)
    return voulus


def sans_pareil(chemin, pris):
    """Ajoute « (2) » si ce nom est déjà pris, avec ou sans majuscules."""
    debut, fin = os.path.splitext(chemin) if os.path.splitext(chemin)[1].lower() in EXTENSIONS else (chemin, '')
    n = 2
    while meme_nom(chemin) in pris:
        chemin, n = f'{debut} ({n}){fin}', n + 1
    pris.add(meme_nom(chemin))
    return chemin


class Cle:
    """Ce qu'il y a sur la clé, et à quelle chanson de la tour appartient chaque fichier."""
    def __init__(self, liste, racine, cle):
        self.liste, self.racine, self.cle = liste, racine, cle
        self.numeros = {r['id'] for r in liste.base.execute('SELECT id FROM chansons')}
        self.gardes = {r['chanson']: r['garde'] for r in liste.base.execute('SELECT chanson, garde FROM doublons WHERE garde != 0')}
        ecrites = {r['chemin']: r for r in liste.base.execute('SELECT * FROM ecrites WHERE cle=?', (cle,))}
        vues = {r['chemin']: r for r in liste.base.execute('SELECT * FROM vues WHERE cle=?', (cle,))}
        self.fichiers, self.a_qui, self.par_chanson, self.version = {}, {}, {}, {}
        for chemin, s in chansons_du_dossier(racine):
            relatif = os.path.relpath(chemin, racine)
            self.fichiers[meme_nom(relatif)] = (relatif, s)
            for r in (ecrites.get(cle_du_chemin(relatif)), vues.get(os.fsencode(relatif))):
                if r and (r['taille'], r['date']) == (s.st_size, s.st_mtime_ns) and self.vraie(r['chanson']):
                    self.noter(relatif, self.vraie(r['chanson']))
                    if 'tour_date' in r.keys() and r['chanson'] in self.numeros:
                        self.version[relatif] = (r['tour_taille'], r['tour_date'])
                    break

    def vraie(self, numero):
        """La chanson de la tour. Pour un doublon mis de côté : celle qui a été gardée."""
        for _ in range(20):
            if numero in self.numeros or not numero:
                break
            numero = self.gardes.get(numero)
        return numero if numero in self.numeros else None

    def noter(self, relatif, numero):
        self.a_qui[relatif] = numero
        self.par_chanson.setdefault(numero, []).append(relatif)

    def oublier(self, relatif):
        self.fichiers.pop(meme_nom(relatif), None)
        self.version.pop(relatif, None)
        numero = self.a_qui.pop(relatif, None)
        if numero:
            self.par_chanson[numero].remove(relatif)

    def retenir(self, relatif, numero, version):
        """À noter avant que le fichier ait ce nom : une coupure ne le fait jamais passer pour une nouvelle chanson."""
        s = os.lstat(self.racine / relatif)
        self.fichiers[meme_nom(relatif)] = (relatif, s)
        self.noter(relatif, numero)
        self.version[relatif] = version

    def ecrire_note(self, relatif, s, numero, version):
        with self.liste.base:
            self.liste.base.execute('INSERT OR REPLACE INTO ecrites VALUES (?,?,?,?,?,?,?)',
                                    (self.cle, cle_du_chemin(relatif), s.st_size, s.st_mtime_ns, numero, *version))

    def deplacer(self, vieux, nouveau):
        s, numero, version = os.lstat(self.racine / vieux), self.a_qui[vieux], self.version.get(vieux, (0, 0))
        self.ecrire_note(nouveau, s, numero, version)
        (self.racine / nouveau).parent.mkdir(parents=True, exist_ok=True)
        os.rename(self.racine / vieux, self.racine / nouveau)
        self.oublier(vieux)
        self.retenir(nouveau, numero, version)

    def nom_libre(self, voulu, numero):
        """Le nom voulu, une fois libéré. Un fichier que la tour ne connaît pas garde le sien, et la chanson prend « (2) »."""
        n, chemin = 2, voulu
        while True:
            la, _ = self.fichiers.get(meme_nom(chemin), (None, None))
            ici = self.racine / chemin
            autre = os.path.lexists(ici) and not (la and os.path.samefile(ici, self.racine / la))
            if not autre and (not la or self.a_qui.get(la) == numero):
                return chemin
            if not autre and la in self.a_qui:         # une autre chanson de la tour, qui aura sa place à elle
                a_cote = f'{os.path.splitext(la)[0]} (à placer {self.a_qui[la]}-{n}){os.path.splitext(la)[1]}'
                if not os.path.lexists(self.racine / a_cote):
                    self.deplacer(la, a_cote)
                    return chemin
            chemin, n = f'{os.path.splitext(voulu)[0]} ({n}){os.path.splitext(voulu)[1]}', n + 1

    def effacer(self, relatif):
        """Seulement si le fichier n'a pas changé depuis qu'il a été regardé."""
        fichier, s = self.racine / relatif, self.fichiers[meme_nom(relatif)][1]
        ici = os.lstat(fichier)
        if (ici.st_size, ici.st_mtime_ns) == (s.st_size, s.st_mtime_ns):
            fichier.unlink()
            self.oublier(relatif)

    def ecrire(self, source, voulu, numero):
        """Copie et relit la clé avant de toucher à quoi que ce soit. Faux s'il n'y a pas assez de place."""
        s = source.stat()
        if shutil.disk_usage(self.racine).free < s.st_size + 20 * MO:
            return False
        temp = self.racine / TEMP_CLE
        try:
            attendue = copier_et_compter(source, temp)
            if somme(temp) != attendue:
                raise Refus('❌ La clé a mal gardé une chanson, elle est peut-être usée. J\'arrête : les chansons pas encore remplacées sont intactes.')
            date = int(s.st_mtime) // 2 * 2         # FAT compte par 2 secondes
            os.utime(temp, (date, date))
            relatif = self.nom_libre(voulu, numero)
            self.ecrire_note(relatif, os.lstat(temp), numero, (s.st_size, s.st_mtime_ns))
            (self.racine / relatif).parent.mkdir(parents=True, exist_ok=True)
            vieux = self.fichiers.get(meme_nom(relatif), (None,))[0]
            if vieux and vieux != relatif:       # la même chose avec d'autres majuscules
                self.effacer(vieux)
            os.replace(temp, self.racine / relatif)
            if vieux:
                self.oublier(vieux)
            self.retenir(relatif, numero, (s.st_size, s.st_mtime_ns))
            return True
        finally:
            temp.unlink(missing_ok=True)

    def placer(self, chanson, voulu):
        """« ecrite », « bonne » si elle y était déjà, ou « place » s'il en manque. Les vieilles copies partent après."""
        numero, source = chanson['id'], MUSIQUE / os.fsdecode(chanson['chemin'])
        try:
            s = source.stat()
        except OSError as e:
            raise Illisible(str(e)) from e
        bonne = next((f for f in self.par_chanson.get(numero, ()) if self.version.get(f) == (s.st_size, s.st_mtime_ns)), None)
        resultat = 'bonne'
        if not bonne:
            if not self.ecrire(source, voulu, numero):
                return 'place'
            resultat = 'ecrite'
            bonne = next(f for f in self.par_chanson[numero] if self.version.get(f) == (s.st_size, s.st_mtime_ns))
        elif bonne != voulu and (libre := self.nom_libre(voulu, numero)) != bonne:
            if self.a_qui.get(self.fichiers.get(meme_nom(libre), ('',))[0]) == numero and meme_nom(libre) != meme_nom(bonne):
                self.effacer(self.fichiers[meme_nom(libre)][0])      # une vieille copie de la même chanson
            self.deplacer(bonne, libre)
            bonne = libre
        for vieux in [f for f in self.par_chanson[numero] if f != bonne]:
            self.effacer(vieux)
        return resultat


def cle_du_chemin(relatif):
    return os.fsencode(unicodedata.normalize('NFC', os.fsdecode(relatif)))


def somme(fichier):
    h = hashlib.sha256()
    with open(fichier, 'rb') as f:
        os.posix_fadvise(f.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)      # relire la clé pour vrai, pas la mémoire
        while bloc := f.read(MO):
            h.update(bloc)
    return h.digest()


def copier_et_compter(source, temp):
    """Copie jusque sur la clé pour vrai, et donne la somme de l'original."""
    h = hashlib.sha256()
    with open(temp, 'wb') as g:
        try:
            f = open(source, 'rb')
        except OSError as e:
            raise Illisible(str(e)) from e
        with f:
            while True:
                try:
                    bloc = f.read(MO)
                except OSError as e:
                    raise Illisible(str(e)) from e
                if not bloc:
                    break
                h.update(bloc)
                g.write(bloc)
        g.flush()
        os.fsync(g.fileno())
    return h.digest()


def mettre_cover(source, dossier):
    """Le cover de la tour, et une image cachée dont icones-cle.sh fait l'icône du dossier sur le Mac."""
    image = next(source.glob('cover.*'), None)
    if not image or not dossier.is_dir() or shutil.disk_usage(dossier).free < 20 * MO:
        return
    octets = image.read_bytes()
    la = dossier / image.name
    if la.is_file() and la.read_bytes() == octets:
        return
    for vieille in list(dossier.glob('.pochette.*')) + [v for v in dossier.glob('[cC]over.*') if VIEUX_RESTES.fullmatch(v.name)]:
        vieille.unlink()
    (dossier / f'.pochette{image.suffix}').write_bytes(octets)
    la.write_bytes(octets)      # en dernier : après une coupure, un cover pas pareil fait tout reprendre


def fermer_vieux_dossiers(liste, racine, cle):
    """Enlève les dossiers d'où viennent les chansons, s'il ne reste qu'un cover ou une icône dedans. Tout autre fichier reste."""
    dossiers = set()
    for r in liste.base.execute('SELECT chemin FROM vues WHERE cle=? UNION SELECT chemin FROM ecrites WHERE cle=?', (cle, cle)):
        dossiers.update(Path(os.fsdecode(r['chemin'])).parents)
    dossiers.discard(Path())
    if (racine / DESORDRE).is_dir():
        dossiers.update(Path(d).relative_to(racine) for d, _, _ in os.walk(racine / DESORDRE))
    for relatif in sorted(dossiers, key=lambda d: -len(d.parts)):
        dossier = racine / relatif
        if relatif.parts[0] == PAPA or dossier.is_symlink() or not dossier.is_dir():
            continue
        contenu = list(dossier.iterdir())
        if all(VIEUX_RESTES.fullmatch(f.name) and not f.is_dir() for f in contenu):
            for f in contenu:
                f.unlink()
            dossier.rmdir()


def places_sur_la_cle(liste, chansons):
    """({numéro : son chemin sur la clé}, {dossier de la tour : son dossier sur la clé})."""
    dossiers, pris, places, images = dossiers_de_la_cle(liste, chansons), set(), {}, {}
    for c in chansons:
        ici, album = os.path.dirname(c['chemin']), dossier_album(c['chemin'])
        images[album] = dossiers[album]
        images[ici] = dossiers[album] if ici == album else f'{dossiers[album]}/{os.fsdecode(os.path.basename(ici))}'
        places[c['id']] = sans_pareil(f'{images[ici]}/{os.path.basename(os.fsdecode(c["chemin"]))}', pris)
    return places, images


def ranger_cle(racine, cle):
    preparer()
    racine = Path(racine)
    with verrou('cle'):
        liste = Liste()
        if liste.en_attente(1)[0]:
            raise Refus('❌ Le tri n\'est pas fini. Recommence après « Tri fini ».')
        try:
            texte = mettre_a_jour_la_cle(liste, racine, cle)
            os.sync()
        except OSError as e:
            horodater(DETAILS, f'⚠ clé : {type(e).__name__} : {e}')
            raise Refus('❌ La clé a été retirée, ou elle ne répond plus. Rebranche-la et recolle la même commande : ça continue où c\'était rendu. ({e.strerror})') from e
    print(texte, flush=True)


def mettre_a_jour_la_cle(liste, racine, cle):
    """Chaque chanson de la clé devient celle de la tour. La vieille part seulement quand la nouvelle est écrite et relue."""
    (racine / TEMP_CLE).unlink(missing_ok=True)
    chansons = liste.base.execute('SELECT * FROM chansons ORDER BY chemin').fetchall()
    print(f'⏳ Je compare ta clé avec les {len(chansons)} chansons de la tour. Laisse-la branchée.', flush=True)
    places, images = places_sur_la_cle(liste, chansons)
    sur_cle, compte = Cle(liste, racine, cle), {'ecrite': 0, 'bonne': 0, 'illisible': 0}
    a_faire = sorted(chansons, key=lambda c: places[c['id']])      # dans l'ordre des albums : bien des radios de char jouent dans l'ordre d'écriture
    total, fait, avancement = sum(c['taille'] or 0 for c in chansons), 0, Avancement('Musique rangée sur la clé')
    while a_faire:
        sans_place = []
        for c in a_faire:
            try:
                resultat = sur_cle.placer(c, places[c['id']])
            except Illisible as e:
                horodater(DETAILS, f'⚠ pas mise sur la clé ({e}) : {os.fsdecode(c["chemin"])}')
                resultat = 'illisible'
            if resultat == 'place':
                sans_place.append(c)
                continue
            compte[resultat] += 1
            fait += c['taille'] or 0
            avancement.montrer(fait, total)
        if len(sans_place) == len(a_faire):
            break
        a_faire = sans_place        # les vieilles copies parties ont pu faire de la place
    for source, dossier in images.items():
        mettre_cover(MUSIQUE / os.fsdecode(source), racine / dossier)
    fermer_vieux_dossiers(liste, racine, cle)
    debut = '⚠ La clé n\'est pas complète, mais tu peux la retirer' if a_faire else '🎉 Clé prête, tu peux la retirer'
    texte = f'{debut} : {pluriel(compte["ecrite"], "chanson mise", "chansons mises")} à jour, {compte["bonne"]} déjà bonnes'
    if a_faire:
        texte += f'. Pas assez de place pour {pluriel(len(a_faire), "chanson", "chansons")} : leurs vieilles copies sont restées'
    if compte['illisible']:
        texte += f'. ⚠ {pluriel(compte["illisible"], "chanson", "chansons")} que la tour n\'a pas pu relire'
    inconnus = len(sur_cle.fichiers) - len(sur_cle.a_qui)
    if inconnus:
        texte += f'. {pluriel(inconnus, "autre fichier de musique, laissé où il était", "autres fichiers de musique, laissés où ils étaient")}'
    return texte + '.'


def service_actif(nom):
    r = subprocess.run(['systemctl', 'list-units', '--no-legend', '--state=active,activating', nom], capture_output=True, text=True)
    return bool(r.stdout.strip())


def demander_rangement():
    liste = ouvrir_noms()
    combien, octets = liste.base.execute('SELECT count(*), sum(taille) FROM chansons').fetchone()
    print(f'Ta clé va devenir pareille à la tour : {combien} chansons ({(octets or 0) / 1024 ** 3:.0f} Go), avec les bons noms, les bons dossiers et les photos.\n'
          f'  • Les dossiers « {ALBUMS} » et « {ARTISTES} », avec « {SOLO} », « {REBASSED} » et « {HUMOUR} » à côté.\n'
          '  • Chaque vieille chanson est effacée de la clé seulement quand sa belle version y est écrite et relue. Les doublons mis de côté partent aussi de la clé.\n'
          '  • Les vieux dossiers d\'albums vides partent, avec leur vieux cover et leur icône.\n'
          f'  • « {PAPA} » et les fichiers que la tour ne connaît pas ne bougent pas. Sur la tour, rien n\'est effacé.')
    if input('Écris OUI pour continuer : ').strip().upper() != 'OUI':
        raise Refus(ANNULE)
    CLE_DEMANDEE.touch()
    subprocess.run(['sudo', 'systemctl', 'start', '--no-block', 'importer-musique-ranger.service'], check=True)
    print('✔ C\'est noté. Branche la clé dans la tour si ce n\'est pas fait, et laisse-la branchée jusqu\'à « 🎉 Clé prête ».\n'
          '  La tour prend d\'abord les chansons qui lui manquent, les range, puis remplit la clé. Ça prend plusieurs heures.\n'
          '  Pour voir où c\'est rendu :  importer-musique')


def trouver_la_cle():
    """(appareil, format, numéro) de la clé déjà importée, ou None."""
    base = sqlite3.connect(f'file:{urllib.parse.quote(str(IMPORT / "chansons.db"))}?mode=ro', uri=True, timeout=120)
    connues = [r[0] for r in base.execute('SELECT cle FROM vues GROUP BY cle ORDER BY count(*) DESC LIMIT 1')]     # la grosse clé, pas une petite
    base.close()
    for nom in sorted(os.listdir('/sys/class/block')):
        appareil = f'/dev/{nom}'
        try:
            infos = {} if deja_montee(appareil) else infos_cle(appareil)
        except Refus:       # retirée pendant qu'on regarde
            continue
        cle = infos.get('UUID') or infos.get('LABEL')
        if cle in connues:
            return appareil, infos.get('TYPE'), cle
    return None


def tour_occupee():
    return any(service_actif(f'importer-musique{nom}.service') for nom in ('@*', '-tri', '-noms', '-reconnaitre', '-reconnaitre-tout'))


def attendre_la_cle():
    """La clé, une fois que la tour a fini d'en prendre les nouvelles chansons et de les ranger."""
    calme, sans_cle = 0, 0
    while calme < CALME:
        occupee = tour_occupee()
        trouvee = None if occupee else trouver_la_cle()
        calme = calme + 1 if trouvee else 0
        sans_cle = 0 if occupee or trouvee else sans_cle + 1
        if sans_cle > ATTENTE_CLE:
            raise Refus('❌ Je ne trouve pas ta clé. Branche-la dans la tour, puis recolle la même commande.')
        time.sleep(ESSAI_CLE)
    return trouvee


def ranger_en_root():
    """Ouvre la clé en écriture pour ce service seulement."""
    proprio = proprietaire()
    dire('⏳ Commande reçue. Je remplis la clé dès qu\'elle est branchée et que la tour a fini de ranger.')
    try:
        appareil, systeme, cle = attendre_la_cle()
    finally:
        CLE_DEMANDEE.unlink(missing_ok=True)
    dossier = MONTAGES / f'ranger-{Path(appareil).name}'
    monter(appareil, systeme, dossier, ecrire=proprio)
    try:
        sans_root('ranger', str(dossier), cle)
    finally:
        subprocess.run(['umount', str(dossier)], check=False)


def connecter():
    if not os.access(MUSIQUE, os.W_OK) or os.getuid() == 0:
        raise Refus(PAS_SUDO)
    preparer()
    print('1. Va sur https://acoustid.org/login et connecte-toi avec Google ou ton courriel (gratuit).\n'
          '2. Va sur https://acoustid.org/new-application, mets « Ma musique » comme nom et 1.0 comme version. Ça donne la première clé.\n'
          '3. Va sur https://acoustid.org/api-key : c\'est la deuxième clé, la tienne.\n')
    cles = {'application': input('Colle la clé de l\'application : ').strip(), 'utilisateur': input('Colle ta clé à toi : ').strip()}
    if not all(re.fullmatch(r'[\w-]{4,64}', c) for c in cles.values()):
        raise Refus('❌ Une des clés n\'a pas l\'air complète. Je n\'ai rien gardé.')
    CLES_ACOUSTID.unlink(missing_ok=True)
    with open(os.open(CLES_ACOUSTID, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as f:
        json.dump(cles, f)
    print('✔ Clés gardées sur la tour.\n')


def montrer(fichier, lignes, rien):
    try:
        print('\n'.join(fichier.read_text(encoding='utf-8').splitlines()[-lignes:]))
    except OSError:
        print(rien)


A_TAPER = {'connecter': connecter, 'ranger-cle': demander_rangement, 'reconnaitre': demander_reconnaissance, 'liste-noms': liste_noms,
           'appliquer-noms': appliquer_noms, 'annuler-noms': annuler_noms, 'annuler-corrections': annuler_corrections, 'artiste': donner_artiste, 'annuler-solo': annuler_solo, 'remettre-solo': remettre_solo,
           'doubles': montrer_doubles, 'annuler-doubles': annuler_doubles, 'bilan': montrer_bilan, 'tout-ranger': tout_ranger,
           'liste-doublons': liste_doublons, 'annuler-doublons': annuler_doublons, 'humour': mettre_dans_humour,
           'mettre-photos': demander_photos, 'annuler-photos': annuler_photos, 'photos-a-voir': photos_a_voir}
TRAVAUX = {'copier': copier_cle, 'trier': trier, 'completer': completer, 'reconnaitre': reconnaitre, 'ranger': ranger_cle}


def main():
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))   # range les fichiers temporaires et démonte la clé
    action, *reste = sys.argv[1:] or ['etat']
    actions = {'cle': lire_cle, 'tri': lambda: sans_root('trier'), 'noms': completer_en_service,
               'reconnaitre-service': lambda *tout: sans_root('reconnaitre', *tout), 'ranger-service': ranger_en_root, **A_TAPER}
    try:
        if action in actions:
            actions[action](*reste)
        elif action == 'travail':
            try:
                TRAVAUX[reste[0]](*reste[1:])
            except Refus as e:
                print(e, flush=True)
        elif action == 'details':
            montrer(DETAILS, 200, 'Aucune chanson regardée pour l\'instant.')
        else:
            montrer(ETAT / 'journal.txt', 8, 'Aucune clé lue pour l\'instant. Branche ta clé dans la tour, ça part tout seul.')
    except Refus as e:
        if action in A_TAPER:
            sys.exit(str(e))
        dire(str(e))


if __name__ == '__main__':
    main()
