// Les réponses de Pablo déjà fabriquées, gardées sur le disque : elles sortent tout de suite, même après un redémarrage.
// Un dossier par voix, un fichier WAV par phrase, nommé avec l'empreinte du texte. Au-delà de MAX, les moins utilisées partent.
const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');

const MAX = 3000;                  // environ 150 Ko par phrase, donc 450 Mo au plus

const chemin = (dossier, texte) => path.join(dossier, crypto.createHash('sha256').update(texte).digest('hex').slice(0, 32) + '.wav');

// Retourne { son, duree }, ou null si la phrase n'est pas là
async function lire(dossier, texte) {
  const f = chemin(dossier, texte);
  try {
    const son = await fs.readFile(f), ici = new Date();
    await fs.utimes(f, ici, ici);  // servie aujourd'hui : elle reste
    return { son, duree: (son.length - 44) / son.readUInt32LE(28) };
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[sortie] ' + e.message);
    return null;
  }
}

async function menage(dossier) {
  const noms = (await fs.readdir(dossier)).filter(n => n.endsWith('.wav'));
  if (noms.length <= MAX) return;
  const l = await Promise.all(noms.map(async n => ({ n, quand: (await fs.stat(path.join(dossier, n))).mtimeMs })));
  l.sort((a, b) => a.quand - b.quand);
  // Un peu plus que nécessaire, pour ne pas recommencer à chaque phrase
  await Promise.all(l.slice(0, noms.length - MAX + 100).map(x => fs.unlink(path.join(dossier, x.n))));
}

async function ecrire(dossier, texte, son) {
  const f = chemin(dossier, texte);
  await fs.mkdir(dossier, { recursive: true });
  await fs.writeFile(f + '.tmp', son);
  await fs.rename(f + '.tmp', f);  // à la fin seulement : une coupure ne laisse pas une phrase à moitié écrite
  await menage(dossier);
}

module.exports = { lire, ecrire, MAX };
