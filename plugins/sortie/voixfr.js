// Les voix françaises du panneau, fabriquées sur le serveur : rien ne sort de la maison, et c'est gratuit.
// Téléchargées une seule fois dans sortie-voix/, et chaque fichier est vérifié avec son empreinte :
// - sherpa-onnx (github.com/k2-fsa/sherpa-onnx) : le moteur ;
// - « siwis » de Piper (environ 80 Mo) : la voix de femme ;
// - Kokoro (environ 350 Mo) : Pablo, un homme qui parle espagnol et à qui on fait lire du français.
const fs = require('fs');
const path = require('path');
const { execFile, fork } = require('child_process');
const commande = require('../../outils/commande');
const { prendre } = require('../voix/modeles');
const reserve = require('./reserve');

const DOSSIER = path.join(__dirname, '..', '..', 'sortie-voix');
const PUBLIE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/';
const MOTEUR = { dossier: 'moteur', url: 'https://registry.npmjs.org/sherpa-onnx-linux-x64/-/sherpa-onnx-linux-x64-1.13.8.tgz', algo: 'sha512', format: 'base64',
  empreinte: '6plnhjagsSeTntCgnlag86hWbs/uZE9Crms1LgOb68/1nKsIQjMd+WG519m+aPwT6TrsBOiEMzrx41t8sL5L5g==', options: '-xzf' };
const voix = (dossier, archive, empreinte, reste) => ({ dossier, url: PUBLIE + archive + '.tar.bz2', algo: 'sha256', format: 'hex', empreinte, options: '-xjf', ...reste });
const VOIX = {
  femme: voix('voix', 'vits-piper-fr_FR-siwis-medium', '375909aa30842b3a4efa10b1beb1d761af792960ae6873b4d53889f96c66195b', { modele: 'fr_FR-siwis-medium.onnx' }),
  pablo: voix('voix-pablo2', 'kokoro-multi-lang-v1_0', '60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4', {
    modele: 'model.onnx',
    // Son accent : les R sont roulés, « u » se dit « ou », « z » se dit « s », et le « e » muet se dit « é »
    accent: { ʁ: 'r', y: 'u', z: 's', ə: 'e' },
    remplace: 'voix-pablo',    // l'ancienne voix de Pablo, trop difficile à comprendre
  }),
};
const DELAI = 45000;            // compte aussi les phrases qui attendent leur tour
const GARDES = 60;   // phrases déjà fabriquées qu'on garde en mémoire : « La lumière est allumée » sort tout de suite la 2e fois

let etat = 'absente', erreur = '', installation = null, enfant = null, numero = 0, attentes = {}, choix = 'femme', calcul = 0;
let pretes = new Map();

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
  if (p.accent) accentuer(path.join(tmp, 'tokens.txt'), p.accent);
  fs.renameSync(tmp, dest);   // à la fin seulement : une coupure ne laisse pas un dossier à moitié rempli
  fs.unlinkSync(archive);
  if (p.remplace) fs.rmSync(path.join(DOSSIER, p.remplace), { recursive: true, force: true });
}

// tokens.txt donne le numéro de chaque son dans la voix : on donne à un son le numéro d'un autre
function accentuer(fichier, accent) {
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
  pretes = new Map();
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
    .replace(/(\d)\s*h\s*(?=\d)/g, '$1 heures ').replace(/\b([01]) heures/g, '$1 heure').replace(/(\d)\s*min\b/g, '$1 minutes')
    .replaceAll('¢', 'cents').replaceAll('&', 'et').replaceAll('/', ', ')
    .replace(/\s+/g, ' ').trim().slice(0, 700);
}

// Garde la promesse, pas le son : une phrase demandée pendant qu'elle se fabrique n'est pas refaite
// garder : sur le disque aussi. Seulement pour les réponses de Pablo : les messages et les rendez-vous ne sont jamais gardés.
function fabriquer(texte, garder) {
  const gardees = pretes;
  if (!gardees.has(texte)) {
    gardees.set(texte, (garder ? fabriquerEtGarder(texte) : fabriquerVraiment(texte)).catch(e => { gardees.delete(texte); throw e; }));
    if (gardees.size > GARDES) gardees.delete(gardees.keys().next().value);
  }
  const p = gardees.get(texte);
  gardees.delete(texte); gardees.set(texte, p);   // la dernière servie est la dernière à partir
  return p;
}
async function fabriquerEtGarder(texte) {
  const dossier = path.join(DOSSIER, 'phrases-' + VOIX[choix].dossier);
  const gardee = await reserve.lire(dossier, texte);
  if (gardee) return gardee;
  const v = await fabriquerVraiment(texte);
  reserve.ecrire(dossier, texte, v.son).catch(e => console.error('[sortie] ' + e.message));   // disque plein : il parle quand même
  return v;
}
async function fabriquerVraiment(texte) {
  if (!enfant) {
    const p = preparer();
    if (etat === 'installation') { p.catch(() => {}); throw new Error('La voix du Google Home s\'installe encore'); }
    await p;
  }
  const debut = Date.now();
  const son = await new Promise((resolve, reject) => {
    const id = ++numero;
    attentes[id] = { resolve, reject, t: setTimeout(() => { delete attentes[id]; reject(new Error('La voix est trop lente')); }, DELAI) };
    enfant.send({ id, texte });
  });
  calcul = Date.now() - debut;
  return son;
}

module.exports = { preparer, fabriquer, choisir, nettoyer, etat: () => ({ etat, erreur, choix, calcul }) };
