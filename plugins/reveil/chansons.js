// La chanson du réveil :
// - « fichiers » : une chanson complète, au hasard parmi celles ajoutées dans Réglages > Réveil (gardées dans reveil-chansons/) ;
// - « top » : un extrait de 30 secondes d'une chanson écoutée cette semaine (Deezer offre seulement l'extrait gratuitement).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DOSSIER = path.join(__dirname, '..', '..', 'reveil-chansons');
const TYPES = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.wav': 'audio/wav', '.ogg': 'audio/ogg' };
const TAILLE_MAX = 60 * 1024 * 1024, DELAI = 8000, ESSAIS = 4;

const type = nom => TYPES[path.extname(nom).toLowerCase()];
const sansFin = nom => path.basename(nom, path.extname(nom));

function lister() {
  try { return fs.readdirSync(DOSSIER).filter(type).sort((a, b) => a.localeCompare(b, 'fr')); }
  catch (e) { return []; }   // aucune chanson ajoutée encore
}

// Nom de fichier simple seulement : jamais un chemin
function chemin(nom) {
  nom = path.basename(String(nom || ''));
  if (nom.startsWith('.') || !type(nom)) throw new Error('Choisis une chanson en MP3, M4A, AAC, FLAC, WAV ou OGG');
  return path.join(DOSSIER, nom);
}

function recevoir(req, nom) {
  const dest = chemin(nom), tmp = dest + '.envoi';
  fs.mkdirSync(DOSSIER, { recursive: true });
  return new Promise((resolve, reject) => {
    const f = fs.createWriteStream(tmp);
    let taille = 0;
    const rater = e => { req.unpipe(f); req.resume(); f.destroy(); fs.rm(tmp, { force: true }, () => reject(e)); };
    req.on('data', d => { taille += d.length; if (taille > TAILLE_MAX) rater(new Error('Ce fichier est trop gros (60 Mo maximum)')); });
    req.on('aborted', () => rater(new Error('Envoi interrompu')));
    f.on('error', rater);
    f.on('finish', () => { fs.renameSync(tmp, dest); resolve(); });
    req.pipe(f);
  });
}

// Au hasard, mais pas la même que la dernière fois
function melanger(l, derniere) {
  const r = l.filter(x => x !== derniere);
  for (let i = r.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [r[i], r[j]] = [r[j], r[i]];
  }
  return l.includes(derniere) ? r.concat([derniere]) : r;
}

async function prendre(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(DELAI) });
  if (!r.ok) throw new Error('Deezer ne répond pas (' + r.status + ')');
  return r;
}
async function extrait(cle, c) {
  const r = await (await prendre('https://api.deezer.com/search?limit=1&q=' + encodeURIComponent((c.artiste + ' ' + c.titre).trim()))).json();
  const url = r.data && r.data[0] && r.data[0].preview;
  if (!url || !/^https:\/\/[\w.-]+\.dzcdn\.net\//.test(url)) return null;
  const data = Buffer.from(await (await prendre(url)).arrayBuffer());
  return { cle, titre: c.titre + (c.artiste ? ' de ' + c.artiste : ''), type: 'audio/mpeg', son: { data } };
}

async function duTop(derniere) {
  const p = global.panneauPlugins.appareils;
  const l = p ? (await p.actions.top.run()).chansons : [];
  if (!l.length) throw new Error('Aucune chanson écoutée cette semaine');
  const parCle = new Map(l.map(c => [c.artiste + '|' + c.titre, c]));
  for (const cle of melanger([...parCle.keys()], derniere).slice(0, ESSAIS)) {
    const x = await extrait(cle, parCle.get(cle));
    if (x) return x;
  }
  throw new Error('Deezer n\'a pas d\'extrait pour tes chansons de la semaine');
}

// -> { cle, titre, type, son }, ou une erreur qui dit pourquoi il n'y a pas de chanson
async function choisir(source, derniere) {
  if (source !== 'fichiers') return duTop(derniere);
  const nom = melanger(lister(), derniere)[0];
  if (!nom) throw new Error('Aucune chanson ajoutée');
  return { cle: nom, titre: sansFin(nom), type: type(nom), son: { fichier: path.join(DOSSIER, nom) } };
}

module.exports = { lister, recevoir, choisir, supprimer: nom => fs.rmSync(chemin(nom), { force: true }) };
