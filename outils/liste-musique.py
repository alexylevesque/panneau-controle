"""Écrit la liste de la musique de la tour, pour trouver les noms à corriger. Ne change rien.
Sur le Mac :  ssh alexy@192.168.2.99 'curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/outils/liste-musique.py | python3 -I -' > ~/Desktop/musique.txt
"""
import json
import os
import sqlite3
import sys

BASE = os.environ.get('MUSIQUE_DOSSIER', '/mnt/musique') + '/.import/chansons.db'
DEMANDES = {
    'chanson': 'SELECT c.id, c.chemin, c.nom, c.taille, length(c.empreinte) AS son, n.artiste, n.titre, n.disque, r.chemin AS avant, r.tags, '
               '(SELECT v.chemin FROM vues v WHERE v.chanson = c.id ORDER BY v.chemin LIMIT 1) AS cle '
               'FROM chansons c LEFT JOIN noms n ON n.chanson = c.id LEFT JOIN regroupees r ON r.chanson = c.id ORDER BY c.chemin',
    'doublon': 'SELECT d.chanson, d.garde, d.a_cote, d.avant, c.chemin FROM doublons d LEFT JOIN chansons c ON c.id = d.garde',
    'album': 'SELECT dossier, chansons, pochette FROM albums',
    'proposition': 'SELECT chanson, nom FROM propositions',
}


def lisible(valeur):
    return os.fsdecode(valeur).encode('utf-8', 'replace').decode() if isinstance(valeur, bytes) else valeur


def sans_empreinte(ligne):
    """L'empreinte du son est longue et ne sert pas ici."""
    if ligne.get('avant') and ligne.get('a_cote'):
        avant = json.loads(ligne['avant'])
        avant['ligne'] = {k: v for k, v in avant['ligne'].items() if k in ('chemin', 'taille')}
        ligne['avant'] = avant
    return ligne


base = sqlite3.connect(f'file:{BASE}?mode=ro', uri=True, timeout=120)
base.row_factory = sqlite3.Row
sys.stdout.reconfigure(encoding='utf-8')
for sorte, demande in DEMANDES.items():
    for r in base.execute(demande):
        print(json.dumps({'sorte': sorte, **sans_empreinte({k: lisible(r[k]) for k in r.keys()})}, ensure_ascii=False))
