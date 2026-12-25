// Maison > DVD : le disque dans le lecteur de la Z200, le tiroir, et le bouton pour partir la copie.
// Tout le travail est fait par serveur/dvd/copie-dvd.py (installé par serveur/installer-dvd.sh).
// Le panneau n'est pas root : il a seulement le droit de démarrer copie-dvd.service, qui refuse les vidéos brouillées par un verrou.
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const commande = require('../../outils/commande');
const stats = require('../serveur/stats');
const parole = require('./parole');

const LECTEUR = '/dev/sr0';
const GARDE = 1500;   // plusieurs appareils regardent en même temps : une seule lecture à la fois

function lancer(programme, args, delai) {
  return new Promise((resolve, reject) => {
    execFile(commande(programme), args, { timeout: delai }, (err, sortie, erreurs) => {
      if (err) reject(Object.assign(new Error(String(erreurs).trim() || 'La tour ne répond pas'), { cause: err }));
      else resolve(sortie);
    });
  });
}

// « 2026-12-25 08:10  ✔ … » : le jour ne sert à rien sur la carte
function ligne(l) {
  const m = /^\d{4}-(\d\d-\d\d) (\d\d:\d\d) {2}(.*)$/.exec(l);
  return m ? { jour: m[1], heure: m[2], texte: m[3] } : { jour: '', heure: '', texte: l };
}

// « ⏳ Conversion de « Hancock » (1 de 1, 92 minutes de vidéo)… »
function conversion(l, secondes) {
  const m = /Conversion de « (.+) » \((\d+) de (\d+), (\d+) minutes/.exec(l || '');
  if (!m) return null;
  const minutes = Number(m[4]);
  return { nom: m[1], rang: Number(m[2]), total: Number(m[3]), minutes, pct: Math.min(99, Math.floor(100 * (secondes || 0) / 60 / Math.max(1, minutes))) };
}

async function lire() {
  let r;
  try {
    r = JSON.parse(await lancer('copie-dvd', ['disque'], 15000));
  } catch (e) {
    // Une vieille version de copie-dvd ne connaît pas « disque » : il reste à lancer l'installation sur la tour
    console.error('[dvd] ' + e.message);
    return { etat: 'installer' };
  }
  return Object.assign(r, { conversion: conversion(r.conversion, r.converti), journal: r.journal.map(ligne) });
}

module.exports = () => {
  if (!stats.ACTIF || !fs.existsSync(LECTEUR)) return null;   // pas de lecteur de DVD sur cet appareil
  parole.ecouter();

  let lecture = null, quand = 0;
  function etat(frais) {
    if (frais || !lecture || Date.now() - quand > GARDE) { quand = Date.now(); lecture = lire(); }
    return lecture;
  }

  async function tiroir(action, reponse) {
    await lancer('copie-dvd', [action], 30000);
    quand = 0;
    return reponse;
  }

  return {
    name: 'DVD',
    icon: '💿',
    actions: {
      ouvrir: { label: 'Ouvrir le tiroir', run: () => tiroir('ouvrir', 'Le tiroir est ouvert') },
      fermer: { label: 'Fermer le tiroir', run: () => tiroir('fermer', 'Je regarde le disque…') },
      copier: {
        label: 'Copier le DVD',
        run: async () => {
          const r = await etat(true);
          if (r.etat === 'copie') throw new Error('Une copie est déjà en cours');
          if (r.etat !== 'disque') throw new Error('Mets d\'abord un DVD dans la tour');
          if (r.deja) throw new Error('Ce DVD est déjà copié');
          await lancer('sudo', ['-n', commande('systemctl'), 'start', '--no-block', 'copie-dvd.service'], 15000);
          quand = 0;
          return 'La copie commence';
        },
      },
    },
    status: () => etat(false),
  };
};
