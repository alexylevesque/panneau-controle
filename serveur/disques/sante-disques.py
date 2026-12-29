#!/usr/bin/python3 -I
"""Lit la santé (SMART) de chaque disque de la tour et la note pour la page Disques du panneau.

Il faut être root pour la lire, et le panneau ne l'est pas : ce programme roule tout seul aux 30 minutes
(sante-disques.timer) et écrit /run/sante-disques/sante.json. Il lit seulement : rien n'est changé sur les disques.
Un disque qui dort n'est pas réveillé : on garde sa dernière lecture.
"""
import json
import os
import subprocess
import sys
import time

SORTIE = '/run/sante-disques/sante.json'
GARDER = ('smart_status', 'temperature', 'power_on_time', 'rotation_rate', 'nvme_smart_health_information_log')


def lancer(*commande):
    # smartctl met des drapeaux dans son code de sortie : on regarde le texte, pas le code
    return subprocess.run(commande, capture_output=True, text=True, timeout=60, check=False).stdout


def disques():
    liste = json.loads(lancer('/usr/bin/lsblk', '-dJpo', 'NAME,TYPE,TRAN,SERIAL'))['blockdevices']
    return [d for d in liste if d['type'] == 'disk' and d['tran'] in ('sata', 'ata', 'sas', 'nvme')]


def lire(nom, dormir_ok):
    options = ['-n', 'standby'] if dormir_ok else []
    r = json.loads(lancer('/usr/sbin/smartctl', '-j', '-i', '-H', '-A', *options, nom))
    if 'smart_status' not in r and 'ata_smart_attributes' not in r and 'nvme_smart_health_information_log' not in r:
        return None
    sante = {c: r[c] for c in GARDER if c in r}
    sante['attributs'] = {
        str(a['id']): {'valeur': a['value'], 'brut': a['raw']['value'], 'rate': a.get('when_failed', '')}
        for a in r.get('ata_smart_attributes', {}).get('table', [])
    }
    sante['lu'] = int(time.time() * 1000)
    return sante


def main():
    try:
        with open(SORTIE, encoding='utf-8') as f:
            avant = json.load(f)['disques']
    except (OSError, ValueError, KeyError):
        avant = {}
    apres = {}
    for d in disques():
        cle = d['serial'] or os.path.basename(d['name'])
        try:
            sante = lire(d['name'], cle in avant)
        except (ValueError, KeyError, OSError, subprocess.TimeoutExpired) as e:
            print(f"{d['name']} : {e}", file=sys.stderr)
            sante = None
        if sante or cle in avant:
            apres[cle] = sante or avant[cle]
    temporaire = SORTIE + '.tmp'
    with open(temporaire, 'w', encoding='utf-8') as f:
        json.dump({'t': int(time.time() * 1000), 'disques': apres}, f)
    os.replace(temporaire, SORTIE)


main()
