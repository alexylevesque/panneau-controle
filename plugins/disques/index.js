// Disques : l'espace libre et la santé de chaque disque de la tour, avec une alerte si un commence à lâcher ou disparaît.
// Les disques et leur espace viennent de lsblk : un nouveau disque apparaît tout seul.
// La santé est lue par serveur/disques/sante-disques.py (installé par serveur/installer-disques.sh), parce qu'il faut être root.
// disques.json retient les disques déjà vus et ce qui a déjà été annoncé.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const commande = require('../../outils/commande');
const pushover = require('../../outils/pushover');
const stats = require('../serveur/stats');
const { juger, details } = require('./sante');

const FICHIER = path.join(__dirname, '..', '..', 'disques.json');
const SANTE = '/run/sante-disques/sante.json';
const MINUTE = 60000, JOUR = 24 * 60 * MINUTE;
const MUSIQUE = '/mnt/musique';
const VERIFIER = 5 * MINUTE;
const VIEUX = 2 * 60 * MINUTE;       // la santé est lue aux 30 minutes : après 2 h, quelque chose ne roule plus
const DISPARU = 8 * MINUTE;          // absent à deux vérifications de suite, pas juste une seconde
const INTERNES = new Set(['sata', 'ata', 'sas', 'nvme']);   // les clés et les disques USB vont et viennent : pas ici
const MARQUES = [[/^(WDC|WD)/i, 'Western Digital'], [/^samsung/i, 'Samsung'], [/^toshiba/i, 'Toshiba'], [/^ST\d/i, 'Seagate'],
  [/^(hgst|hitachi)/i, 'Hitachi'], [/^(kingston|SA400)/i, 'Kingston'], [/^(crucial|CT\d)/i, 'Crucial'], [/^sandisk/i, 'SanDisk'], [/^intel/i, 'Intel']];

function lsblk() {
  return new Promise((resolve, reject) => {
    execFile(commande('lsblk'), ['-Jbo', 'NAME,MAJ:MIN,TYPE,TRAN,MODEL,SERIAL,SIZE,ROTA,MOUNTPOINT,FSSIZE,FSAVAIL'], { timeout: 15000 }, (err, sortie) => {
      if (err) return reject(err);
      try { resolve(JSON.parse(sortie).blockdevices); } catch (e) { reject(e); }
    });
  });
}

// Où chaque partition est montée (« 8:33 » : ['/mnt/films-2', '/mnt/musique']). lsblk donne un seul endroit par partition,
// et la musique est un dossier du disque de films, montré ailleurs (voir serveur/agrandir-musique.sh).
function montages() {
  const m = new Map();
  let lignes = [];
  try { lignes = fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n'); } catch (e) { /* lsblk suffit */ }
  for (const l of lignes) {
    const [, , numero, racine, point] = l.split(' ');
    if (point && (racine === '/' || /^\/(home|mnt|media|srv)\//.test(point))) m.set(numero, (m.get(numero) || new Set()).add(point));
  }
  return m;
}

// Tout ce qui est monté à partir de ce disque, même à travers un RAID ou un LVM
function espaces(d, montes) {
  const points = new Set([d.mountpoint, ...(montes.get(d['maj:min']) || [])]);
  const noms = [...points].filter(p => p && !/^\/(boot|snap)/.test(p)).sort((a, b) => a.localeCompare(b)).map(stats.nomDisque);
  const ici = noms.length && Number(d.fssize) > 0 ? [{ nom: noms.join(' · '), total: Number(d.fssize), libre: Number(d.fsavail) }] : [];
  return ici.concat(...(d.children || []).map(e => espaces(e, montes)));
}

// La musique partage l'espace d'un disque de films : on montre la place qu'elle prend.
// Compter prend du temps : c'est fait à part, une fois par heure, quand le disque n'a rien d'autre à faire. La page n'attend jamais.
let musique = 0;
function peserMusique() {
  execFile(commande('nice'), ['-n', '19', commande('ionice'), '-c', '3', commande('du'), '-s', '--block-size=1', MUSIQUE], { timeout: 30 * MINUTE }, (err, sortie) => {
    const n = Number.parseInt(sortie, 10);   // un dossier illisible donne une erreur, mais le total est bon quand même
    if (n > 0 && !err?.killed) musique = n;
  });
}

function lireSante() {
  try { return JSON.parse(fs.readFileSync(SANTE, 'utf8')); } catch (e) { return null; }   // pas encore installé
}

function decrire(d, sante, montes) {
  const modele = (d.model || '').trim(), ssd = !d.rota, s = sante?.disques[d.serial || d.name];
  const marque = MARQUES.find(m => m[0].test(modele));
  return { cle: d.serial || d.name, marque: marque ? marque[1] : modele || 'Disque', modele, serie: (d.serial || '').slice(-4), ssd,
    taille: Number(d.size), espaces: espaces(d, montes), ...juger(s, ssd), ...details(s, ssd) };
}

const nommer = d => d.marque + ' de ' + (d.taille >= 1e12 ? (d.taille / 1e12).toFixed(1).replace(/\.0$/, '').replace('.', ',') + ' To' : Math.round(d.taille / 1e9) + ' Go');

module.exports = () => {
  if (!stats.ACTIF) return null;   // sur la tablette : rien à montrer

  let vus = {};   // cle : { marque, modele, serie, taille, ssd, vu, rang, defauts, annonce, absence }
  try { vus = JSON.parse(fs.readFileSync(FICHIER, 'utf8')); } catch (e) { /* première fois */ }
  function sauver() {
    fs.writeFileSync(FICHIER + '.tmp', JSON.stringify(vus));
    fs.renameSync(FICHIER + '.tmp', FICHIER);
  }

  async function lire() {
    const sante = lireSante(), montes = montages();
    const presents = (await lsblk()).filter(d => d.type === 'disk' && INTERNES.has(d.tran) && Number(d.size) > 0).map(d => decrire(d, sante, montes));
    const cles = new Set(presents.map(d => d.cle));
    const partis = Object.entries(vus).filter(([cle, v]) => !cles.has(cle) && Date.now() - v.vu > DISPARU)
      .map(([cle, v]) => ({ cle, marque: v.marque, modele: v.modele, serie: v.serie, taille: v.taille, ssd: v.ssd, disparu: true, rang: 2, espaces: [],
        raisons: ['La tour ne le voit plus. Il est débranché, ou il a brisé.'] }));
    return { presents, partis, sante };
  }

  // On retient l'annonce seulement si elle est partie : sinon, on réessaie la prochaine fois
  async function annoncer(titre, texte) {
    try { await pushover(titre, texte); return true; }
    catch (e) { console.error('[disques] ' + e.message); return false; }
  }

  async function verifierSante(d) {
    const v = vus[d.cle] || { rang: 0, defauts: 0, annonce: 0 };
    Object.assign(v, { marque: d.marque, modele: d.modele, serie: d.serie, taille: d.taille, ssd: d.ssd, vu: Date.now(), absence: false });
    vus[d.cle] = v;
    if (d.rang === null) return;
    const lache = d.rang === 2 && v.rang < 2;
    const pire = d.rang > v.rang || (d.rang > 0 && d.defauts > v.defauts);
    if (lache || (pire && Date.now() - v.annonce > JOUR)) {
      const conseil = d.rang === 2 ? 'Copie ce qui est important ailleurs, et pense à le remplacer.' : 'Rien d\'urgent, mais garde un œil dessus.';
      if (!await annoncer(d.rang === 2 ? '🚨 Un disque commence à lâcher' : '⚠️ Un disque à surveiller', nommer(d) + ' : ' + d.raisons.join('. ') + '. ' + conseil)) return;
      v.annonce = Date.now();
    } else if (pire) return;   // déjà annoncé aujourd'hui : on le redira demain si ça dure
    v.rang = d.rang; v.defauts = d.defauts;
  }

  let enCours = false;
  async function verifier() {
    if (enCours) return;
    enCours = true;
    try {
      const { presents, partis } = await lire();
      for (const d of presents) await verifierSante(d);
      for (const d of partis) {
        if (!vus[d.cle].absence) vus[d.cle].absence = await annoncer('🚨 Un disque a disparu', nommer(d) + ' : ' + d.raisons[0]);
      }
      sauver();
    } catch (e) { console.error('[disques] ' + e.message); }
    finally { enCours = false; }
  }
  if (fs.existsSync(MUSIQUE)) {
    peserMusique();
    setInterval(peserMusique, 60 * MINUTE);
  }
  setTimeout(verifier, 20000);
  setInterval(verifier, VERIFIER);

  return {
    name: 'Disques',
    icon: '💽',
    actions: {
      oublier: { label: 'J\'ai enlevé ce disque', run: async ({ cle }) => {
        const { partis } = await lire();
        if (!partis.some(d => d.cle === cle)) throw new Error('Ce disque est encore dans la tour');
        delete vus[cle];
        sauver();
        return 'Disque oublié';
      } },
    },
    async status() {
      const { presents, partis, sante } = await lire();
      const reserves = stats.mesurer().disques;
      // Si la musique a sa propre partition, elle est déjà dans la liste
      const partage = !reserves.some(e => e.point === MUSIQUE) && [...montages().values()].some(p => p.has(MUSIQUE));
      return { disques: presents.concat(partis), espaces: reserves, musique: partage ? { taille: musique } : null, installe: !!sante, lu: sante?.t, vieux: !!sante && Date.now() - sante.t > VIEUX };
    },
  };
};
