// Les voix françaises du panneau, fabriquées sur le serveur : rien ne sort de la maison, et c'est gratuit.
// Téléchargées une seule fois dans sortie-voix/ (environ 80 Mo par voix), et chaque fichier est vérifié avec son empreinte :
// - sherpa-onnx (github.com/k2-fsa/sherpa-onnx) : le moteur ;
// - des voix de Piper : « siwis » (femme, française) et « ald » (homme, mexicain) à qui on fait lire du français : c'est Pablo.
const fs = require('fs');
const path = require('path');
const { execFile, fork } = require('child_process');
const commande = require('../../outils/commande');
const { prendre } = require('../voix/modeles');

const DOSSIER = path.join(__dirname, '..', '..', 'sortie-voix');
const VOIX_PIPER = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-';
const MOTEUR = { dossier: 'moteur', url: 'https://registry.npmjs.org/sherpa-onnx-linux-x64/-/sherpa-onnx-linux-x64-1.13.8.tgz', algo: 'sha512', format: 'base64',
  empreinte: '6plnhjagsSeTntCgnlag86hWbs/uZE9Crms1LgOb68/1nKsIQjMd+WG519m+aPwT6TrsBOiEMzrx41t8sL5L5g==', options: '-xzf' };
const voixPiper = (dossier, nom, empreinte, accent) => ({ dossier, url: VOIX_PIPER + nom + '.tar.bz2', algo: 'sha256', format: 'hex', empreinte, options: '-xjf',
  modele: nom + '.onnx', accent });
// Cette voix n'a appris que les sons de l'espagnol : chaque son français qu'elle ne connaît pas prend le plus proche (u → ou, v → b, z → s…).
// Le dernier (tilde des voyelles « an, on, in ») devient un « n ».
const ACCENT = { y: 'u', ø: 'e', œ: 'e', ə: 'e', ɛ: 'e', ɔ: 'o', ɑ: 'a', ʒ: 'ʝ', z: 's', v: 'β', ɥ: 'w', ʁ: 'ɾ', '\u0303': 'n' };
const VOIX = {
  femme: voixPiper('voix', 'fr_FR-siwis-medium', '375909aa30842b3a4efa10b1beb1d761af792960ae6873b4d53889f96c66195b'),
  pablo: voixPiper('voix-pablo', 'es_MX-ald-medium', 'c60cf7bc853eb01a875fba0756523fecf9d9f46c763b19785d223fc981fb4fb6', ACCENT),
};
const DELAI = 20000;

let etat = 'absente', erreur = '', installation = null, enfant = null, numero = 0, attentes = {}, choix = 'femme';

async function installer(p) {
  const dest = path.join(DOSSIER, p.dossier);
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
  if (p.accent) accentuer(tmp, p.accent);
  fs.renameSync(tmp, dest);   // à la fin seulement : une coupure ne laisse pas un dossier à moitié rempli
  fs.unlinkSync(archive);
}

// tokens.txt donne le numéro de chaque son dans la voix : on donne à un son le numéro d'un autre
function accentuer(dossier, accent) {
  // Le texte est lu avec les règles du français, au lieu de celles de l'espagnol
  fs.writeFileSync(path.join(dossier, 'espeak-ng-data', 'lang', 'roa', 'es-419'),
    'name Pablo\nlanguage es-419\n\nphonemes fr\ndictionary fr\ndictrules 1\ntunes s3 c3 q3 e3\n');
  const fichier = path.join(dossier, 'tokens.txt');
  const lignes = fs.readFileSync(fichier, 'utf8').split('\n').filter(Boolean).map(l => [l.slice(0, l.lastIndexOf(' ')), l.slice(l.lastIndexOf(' ') + 1)]);
  const numeros = new Map(lignes);
  fs.writeFileSync(fichier, lignes.map(([son, n]) => son + ' ' + (numeros.get(accent[son]) || n)).join('\n') + '\n');
}

function lancer(v) {
  return new Promise((resolve, reject) => {
    const p = fork(path.join(__dirname, 'parleur.js'), [path.join(DOSSIER, MOTEUR.dossier), path.join(DOSSIER, v.dossier), v.modele], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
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
      reject(new Error('La voix ne démarre pas sur ce serveur'));
      if (enfant !== p) return;    // remplacée par une autre voix
      const l = Object.values(attentes);
      enfant = null; attentes = {};
      if (etat === 'prete') etat = 'absente';
      l.forEach(a => { clearTimeout(a.t); a.reject(new Error('La voix s\'est arrêtée')); });
    });
  });
}

// Prépare la voix (télécharge au besoin). Plusieurs appels en même temps partagent la même préparation.
function preparer() {
  if (enfant) return Promise.resolve();
  if (!installation) {
    const v = VOIX[choix];
    etat = fs.existsSync(path.join(DOSSIER, v.dossier)) ? 'demarrage' : 'installation'; erreur = '';
    installation = (async () => {
      await installer(MOTEUR);
      await installer(v);
      await lancer(v);
      etat = 'prete';
    })().catch(e => { etat = 'erreur'; erreur = e.message; throw e; }).finally(() => { installation = null; });
  }
  return installation;
}

// Change de voix. Si une autre est en train de s'installer, on attend qu'elle finisse.
async function choisir(nom) {
  if (!VOIX[nom]) throw new Error('Voix inconnue');
  if (nom === choix) return;
  if (installation) await installation.catch(() => {});
  choix = nom;
  const ancien = enfant;
  enfant = null;
  etat = 'absente';
  if (ancien) ancien.kill();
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

module.exports = { preparer, fabriquer, choisir, nettoyer, etat: () => ({ etat, erreur, choix }) };
