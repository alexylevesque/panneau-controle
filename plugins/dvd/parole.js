// Dit sur le Google Home quand la copie d'un disque est finie (ou n'a pas marché), pour savoir quand mettre le prochain. Même la nuit.
// copie-dvd écrit tout dans son journal : on lit seulement les lignes ajoutées depuis le démarrage du panneau.
const fs = require('node:fs');
const path = require('node:path');
const { annoncer } = require('../imprimante/annonce');

const JOURNAL = path.join(process.env.DVD_ETAT || '/var/lib/copie-dvd', 'journal.txt');
const SANS_NOM = /^(video dvd|dvd video|dvd)[\d\s()h-]*$/i;   // « Video dvd », ou « DVD 2026-12-25 15h30 » quand le disque n'a pas de nom
// Les échecs de la copie seulement : ceux de la conversion ne demandent pas de changer le disque
const RATES = ['ne répond plus', 'lire ce disque', 'assez de place', 'pas de vidéo', 'manque le programme', 'Rien n\'a été copié',
  'Ce disque est vide', 'se lit mal', 'pendant la copie'];

// La phrase pour une ligne du journal ; vide = rien à dire
function phrase(l) {
  const fini = /✔ « (.+) » est copié, tu peux reprendre le disque/.exec(l);
  if (fini) return 'La copie de ' + (SANS_NOM.test(fini[1]) ? 'ton DVD' : fini[1]) + ' est finie. Tu peux mettre le prochain disque.';
  if (l.includes('❌') && RATES.some(r => l.includes(r))) return 'Attention, ton DVD n\'a pas été copié. La raison est écrite sur la page DVD.';
  return '';
}

const taille = () => { try { return fs.statSync(JOURNAL).size; } catch { return 0; } };   // pas encore de journal

function nouveautes(depuis, jusqua) {
  const morceau = Buffer.alloc(jusqua - depuis);
  const f = fs.openSync(JOURNAL, 'r');
  try { fs.readSync(f, morceau, 0, morceau.length, depuis); } finally { fs.closeSync(f); }
  return morceau.subarray(0, morceau.lastIndexOf(10) + 1);   // une ligne à moitié écrite attend le prochain tour
}

function ecouter() {
  let lu = taille();
  setInterval(() => {
    const t = taille();
    if (t < lu) lu = t;   // journal vidé
    if (t === lu) return;
    try {
      const neuf = nouveautes(lu, t);
      lu += neuf.length;
      neuf.toString().split('\n').map(phrase).filter(Boolean).forEach(p => annoncer(p, true));
    } catch (e) { console.error('[dvd] ' + e.message); }
  }, 3000).unref();
}

module.exports = { ecouter, phrase };
