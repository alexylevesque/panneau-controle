// La voix française du panneau, fabriquée sur le serveur : rien ne sort de la maison, et c'est gratuit.
// Téléchargée une seule fois dans sortie-voix/ (environ 80 Mo), et chaque fichier est vérifié avec son empreinte :
// - sherpa-onnx (github.com/k2-fsa/sherpa-onnx) : le moteur ;
// - « siwis » de Piper : la voix.
const fs = require('fs');
const path = require('path');
const { execFile, fork } = require('child_process');
const commande = require('../../outils/commande');
const { prendre } = require('../voix/modeles');

const DOSSIER = path.join(__dirname, '..', '..', 'sortie-voix');
const PAQUETS = {
  moteur: { url: 'https://registry.npmjs.org/sherpa-onnx-linux-x64/-/sherpa-onnx-linux-x64-1.13.8.tgz', algo: 'sha512', format: 'base64',
    empreinte: '6plnhjagsSeTntCgnlag86hWbs/uZE9Crms1LgOb68/1nKsIQjMd+WG519m+aPwT6TrsBOiEMzrx41t8sL5L5g==', options: '-xzf' },
  voix: { url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-fr_FR-siwis-medium.tar.bz2', algo: 'sha256', format: 'hex',
    empreinte: '375909aa30842b3a4efa10b1beb1d761af792960ae6873b4d53889f96c66195b', options: '-xjf' },
};
const DELAI = 20000;

let etat = 'absente', erreur = '', installation = null, enfant = null, numero = 0, attentes = {};

async function installer(nom) {
  const dest = path.join(DOSSIER, nom), p = PAQUETS[nom];
  if (fs.existsSync(dest)) return;
  const archive = dest + '.archive', tmp = dest + '.tmp';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(archive, await prendre(p.url, p.algo, p.empreinte, p.format));
  await new Promise((resolve, reject) => {
    execFile(commande('tar'), [p.options, archive, '-C', tmp, '--strip-components=1'], (e, sortie, err) => {
      if (!e) return resolve();
      reject(new Error(/bzip2/.test(err) ? 'il manque bzip2 sur le serveur (sudo apt install bzip2)' : e.message));
    });
  });
  fs.renameSync(tmp, dest);   // à la fin seulement : une coupure ne laisse pas un dossier à moitié rempli
  fs.unlinkSync(archive);
}

function lancer() {
  return new Promise((resolve, reject) => {
    const p = fork(path.join(__dirname, 'parleur.js'), [DOSSIER], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    p.on('message', m => {
      if (m.pret) { enfant = p; return resolve(); }
      const a = attentes[m.id];
      if (!a) return;
      delete attentes[m.id];
      clearTimeout(a.t);
      if (m.erreur) a.reject(new Error(m.erreur)); else a.resolve({ son: Buffer.from(m.son), duree: m.duree });
    });
    p.on('error', reject);
    p.on('exit', () => {
      const l = Object.values(attentes);
      enfant = null; attentes = {};
      if (etat === 'prete') etat = 'absente';
      l.forEach(a => { clearTimeout(a.t); a.reject(new Error('La voix s\'est arrêtée')); });
      reject(new Error('La voix ne démarre pas sur ce serveur'));
    });
  });
}

// Prépare la voix (télécharge au besoin). Plusieurs appels en même temps partagent la même préparation.
function preparer() {
  if (enfant) return Promise.resolve();
  if (!installation) {
    etat = fs.existsSync(path.join(DOSSIER, 'voix')) ? 'demarrage' : 'installation'; erreur = '';
    installation = (async () => {
      for (const nom of Object.keys(PAQUETS)) await installer(nom);
      await lancer();
      etat = 'prete';
    })().catch(e => { etat = 'erreur'; erreur = e.message; throw e; }).finally(() => { installation = null; });
  }
  return installation;
}

// Enlève ce qu'une voix lirait bizarrement (émojis, liens, mise en forme) et dit les unités en mots
function nettoyer(texte) {
  return String(texte || '')
    .replace(/https?:\/\/\S+/g, 'un lien')
    .replace(/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u{FE0F}|\u{200D}/gu, ' ')
    .replace(/[*_`#«»"]/g, ' ')
    .replace(/[-−](?=\d+([.,]\d+)?\s*°)/g, 'moins ')
    .replace(/°\s*C\b|°/g, ' degrés').replaceAll('%', ' pour cent').replace(/\bkm\/h\b/g, 'kilomètres heure')
    .replace(/(\d)\s*h\s*(?=\d)/g, '$1 heures ')
    .replace(/\s+/g, ' ').trim().slice(0, 700);
}

async function fabriquer(texte) {
  if (!enfant) {
    const p = preparer();
    if (etat === 'installation') { p.catch(() => {}); throw new Error('La voix du Google Home s\'installe encore'); }
    await p;
  }
  return new Promise((resolve, reject) => {
    const id = ++numero;
    attentes[id] = { resolve, reject, t: setTimeout(() => { delete attentes[id]; reject(new Error('La voix est trop lente')); }, DELAI) };
    enfant.send({ id, texte });
  });
}

module.exports = { preparer, fabriquer, nettoyer, etat: () => ({ etat, erreur }) };
