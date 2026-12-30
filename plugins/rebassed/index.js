// Machine à rebasser : on choisit une chanson de la tour (ou on en ajoute une), le panneau trouve ses notes de basse en Hz,
// on dit où on les veut, et il fabrique une nouvelle version avec la voix TAA au début. L'originale n'est jamais touchée.
// Rien ne va dans la musique avant qu'on touche « Garder » : l'essai est dans ~/.cache/panneau-rebassed. Le son est calculé par son.js, tag.js et travail.js.
// Réglage possible dans config.json : "rebassed": { "dossier": "/mnt/musique" }
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const commande = require('../../outils/commande');

const SONS = /\.(mp3|flac|m4a|aac|ogg|opus|wma|wav|aiff?|ape|wv)$/i;
const ENVOI_MAX = 600e6;                // octets
const RESERVE = 2e9;                    // octets : place qui reste toujours libre sur le disque de musique
const PERIME = 24 * 3600 * 1000;        // une chanson ajoutée ou un essai oublié est effacé après une journée
const VOIX = { grosse: 'Grosse voix', elle: 'Elle', robot: 'Robot' };
const A_ECOUTER = new Set(['avant.mp3', 'apres.mp3', 'debut.mp3']);
const LOGO = path.join(__dirname, '..', '..', 'serveur', 'musique', 'rebassed.jpg');
const REGLAGES = path.join(__dirname, '..', '..', 'rebassed.json');

const ordre = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
const simple = t => t.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const propre = t => t.replace(/[/\\:*?"<>|\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+/, '').trim().slice(0, 120);
const nombre = (v, min, max, quoi) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${quoi} : entre ${min} et ${max}.`);
  return Math.round(n * 10) / 10;
};

module.exports = (cfg) => {
  if (fs.existsSync('/system/build.prop')) return null;   // pas sur la tablette Android
  const DOSSIER = path.resolve(cfg.dossier || '/mnt/musique'), REBASSED = path.join(DOSSIER, 'Rebassed');
  const CACHE = path.join(os.homedir(), '.cache', 'panneau-rebassed'), MA_VOIX = path.join(CACHE, 'ma-voix.flac');
  let voix = 'elle';
  try { voix = JSON.parse(fs.readFileSync(REGLAGES, 'utf8')).voix; } catch (e) { /* pas encore choisie */ }

  const sources = new Map();            // numéro → { fichier, nom }
  let essai = null, occupe = false;

  async function chansons() {
    const l = await fs.promises.readdir(DOSSIER, { recursive: true, withFileTypes: true });
    return l.filter(e => e.isFile() && SONS.test(e.name)).map(e => path.relative(DOSSIER, path.join(e.parentPath ?? e.path, e.name)))
      .filter(c => !c.split(path.sep).some(p => p.startsWith('.')));
  }
  // Une chose à la fois : la tour a 2 cœurs
  async function seul(faire) {
    if (occupe) throw new Error('Une chanson est déjà en train de se faire. Attends qu\'elle finisse.');
    occupe = true;
    try { return await faire(); } finally { occupe = false; }
  }
  function travail(quoi, reglages) {
    return new Promise((resolve, reject) => {
      execFile(process.execPath, ['--max-old-space-size=4096', path.join(__dirname, 'travail.js'), quoi, JSON.stringify(reglages)], { timeout: 15 * 60000, maxBuffer: 1e6 }, (err, sortie, erreurs) => {
        if (erreurs) console.error('[rebassed] ' + erreurs.trim());
        try {
          const r = JSON.parse(sortie);
          if (r.erreur) reject(new Error(r.erreur)); else resolve(r);
        } catch (e) { reject(new Error('Le calcul s\'est arrêté. Réessaie.')); }
      });
    });
  }
  // Efface ce qui a été oublié dans le cache, sauf ta voix et l'essai en cours
  async function menage() {
    await fs.promises.mkdir(CACHE, { recursive: true });
    for (const nom of await fs.promises.readdir(CACHE)) {
      const f = path.join(CACHE, nom), st = await fs.promises.stat(f).catch(() => null);
      if (st && f !== MA_VOIX && f !== essai?.dossier && Date.now() - st.mtimeMs > PERIME) await fs.promises.rm(f, { recursive: true, force: true });
    }
  }
  const fichierVoix = () => (voix === 'moi' ? MA_VOIX : path.join(__dirname, 'voix', voix + '.flac'));
  const listeVoix = () => [...Object.entries(VOIX), ...(fs.existsSync(MA_VOIX) ? [['moi', 'Ma voix']] : []), ['', 'Sans voix']].map(([id, nom]) => ({ id, nom, choisie: id === voix }));
  // Un nouveau nom si la même version existe déjà : rien n'est écrasé
  function libre(nom) {
    for (let i = 1; ; i++) {
      const f = path.join(REBASSED, nom + (i > 1 ? ` ${i}` : '') + '.flac');
      if (!fs.existsSync(f)) return f;
    }
  }
  function peutEcrire() {
    try { fs.accessSync(REBASSED, fs.constants.W_OK); return true; } catch (e) { return false; }
  }

  async function recevoir(req, dest) {
    let taille = 0;
    const compter = new Transform({ transform(m, _, suite) { taille += m.length; suite(taille > ENVOI_MAX ? new Error('Ce fichier est trop gros.') : null, m); } });
    try { await pipeline(req, compter, fs.createWriteStream(dest)); }
    catch (e) { await fs.promises.rm(dest, { force: true }); throw e; }
  }
  // Ton enregistrement : le silence enlevé, le volume égalisé et un peu d'écho, comme les autres voix
  function preparerVoix(source) {
    const tmp = MA_VOIX + '.tmp.flac';
    const effets = 'silenceremove=start_periods=1:start_threshold=-40dB,areverse,silenceremove=start_periods=1:start_threshold=-40dB,areverse,atrim=0:8,'
      + 'highpass=130,acompressor=threshold=-24dB:ratio=5:attack=4:release=90:makeup=4,equalizer=f=3500:t=q:w=1:g=3,apad=pad_dur=1.2,aecho=1:0.9:214|428:0.25|0.12,aformat=channel_layouts=stereo,alimiter=limit=0.9:level=1';
    return new Promise((resolve, reject) => {
      execFile(commande('ffmpeg'), ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', 'file:' + source, '-map', '0:a:0', '-t', '30', '-af', effets, '-ar', '48000', '-sample_fmt', 's32', '-c:a', 'flac', 'file:' + tmp], { timeout: 60000 }, err => {
        if (err) return reject(new Error('Je n\'ai pas pu lire cet enregistrement.'));
        fs.promises.rename(tmp, MA_VOIX).then(resolve, reject);
      });
    });
  }
  const garderVoix = v => { voix = v; fs.writeFileSync(REGLAGES, JSON.stringify({ voix })); };

  // Par morceaux : Safari refuse de jouer un son sans ça
  function servir(req, res, fichier, type, nom) {
    const taille = fs.statSync(fichier).size, plage = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let debut = 0, fin = taille - 1;
    if (plage && (plage[1] || plage[2])) {
      debut = plage[1] ? Number(plage[1]) : Math.max(0, taille - plage[2]);
      if (plage[1] && plage[2]) fin = Math.min(Number(plage[2]), fin);
      if (debut > fin) { res.writeHead(416, { 'Content-Range': 'bytes */' + taille }); return res.end(); }
    }
    res.writeHead(plage ? 206 : 200, { 'Content-Type': type, 'Content-Length': fin - debut + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      ...(plage ? { 'Content-Range': `bytes ${debut}-${fin}/${taille}` } : {}), ...(nom ? { 'Content-Disposition': 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(nom) } : {}) });
    const f = fs.createReadStream(fichier, { start: debut, end: fin });
    f.on('error', () => res.destroy());
    res.on('close', () => f.destroy());
    f.pipe(res);
  }
  const repondre = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };

  return {
    name: 'Machine à rebasser',
    icon: '🔊',
    actions: {
      chercher: { label: 'Chercher une chanson', run: async ({ texte }) => {
        const mots = simple(String(texte || '')).split(/\s+/).filter(Boolean);
        if (!mots.length) return [];
        return (await chansons()).filter(c => !c.startsWith('Rebassed' + path.sep)).filter(c => { const s = simple(c); return mots.every(m => s.includes(m)); }).sort(ordre.compare).slice(0, 60)
          .map(c => ({ chemin: c, nom: path.parse(c).name, dans: path.dirname(c) }));
      } },
      // Une chanson de la tour (chemin) ou une chanson ajoutée (id) : ses notes de basse
      analyser: { label: 'Trouver les basses', run: ({ chemin, id }) => seul(async () => {
        let s = sources.get(id);
        if (!s) {
          if (!chemin || !(await chansons()).includes(chemin)) throw new Error('Cette chanson a changé de place. Cherche-la encore.');
          s = { fichier: path.join(DOSSIER, chemin), nom: path.parse(chemin).name };
          id = crypto.randomUUID();
          sources.set(id, s);
        }
        const a = await travail('analyser', { source: s.fichier });
        s.artiste = a.artiste;
        s.nom = a.titre && a.artiste ? `${a.artiste} - ${a.titre}` : s.nom.replace(/^\d{2,3}[ .-]+/, '');
        s.titre = a.titre || s.nom;
        s.notes = a.notes.map(n => n.hz);
        return { id, nom: s.nom, notes: a.notes, duree: a.duree, voix: listeVoix() };
      }) },
      voix: { label: 'Choisir la voix', run: ({ id }) => {
        if (!listeVoix().some(v => v.id === id)) throw new Error('Voix inconnue');
        garderVoix(id);
        return listeVoix();
      } },
      creer: { label: 'Créer un essai', run: ({ id, vers, gain }) => seul(async () => {
        const s = sources.get(id);
        if (!s?.notes) throw new Error('Choisis la chanson encore une fois.');
        const hz = s.notes.map((_, i) => nombre(vers?.[i], 15, 120, 'Les Hz')), db = nombre(gain ?? 3, -6, 9, 'La force des basses');
        if (hz.some((v, i) => i && v < hz[i - 1])) throw new Error('Garde les Hz dans le même ordre, du plus bas au plus haut.');
        await menage();
        const vieux = essai, dossier = path.join(CACHE, crypto.randomUUID());
        await fs.promises.mkdir(dossier);
        const suffixe = ` (Rebassed ${[...new Set(hz.map(v => Math.round(v)))].join('-')} Hz)`, image = path.join(REBASSED, 'cover.jpg');
        try {
          const r = await travail('rebasser', { source: s.fichier, dossier, de: s.notes, vers: hz, gain: db, voix: voix ? fichierVoix() : '', titre: s.titre + suffixe, artiste: s.artiste || 'TAA', image: fs.existsSync(image) ? image : LOGO });
          essai = { id: path.basename(dossier), dossier, nom: propre(s.nom) + suffixe, taille: r.taille };
          if (vieux) await fs.promises.rm(vieux.dossier, { recursive: true, force: true });
          return { essai: essai.id, nom: essai.nom, ajout: r.ajout, peutGarder: peutEcrire(), dossier: REBASSED };
        } catch (e) { await fs.promises.rm(dossier, { recursive: true, force: true }); throw e; }
      }) },
      garder: { label: 'Garder dans Rebassed', run: ({ essai: id }) => seul(async () => {
        if (!essai || essai.id !== id) throw new Error('Cet essai n\'existe plus. Refais-le.');
        if (!peutEcrire()) throw new Error('La tour ne me laisse pas écrire dans « Rebassed ».');
        const { bavail, bsize } = await fs.promises.statfs(REBASSED);
        if (bavail * bsize < essai.taille + RESERVE) throw new Error('Il manque de place sur le disque de musique.');
        const dest = libre(essai.nom), tmp = path.join(REBASSED, `.${essai.id}.flac`);
        try {
          await fs.promises.copyFile(path.join(essai.dossier, 'chanson.flac'), tmp);
          await fs.promises.rename(tmp, dest);
        } catch (e) { await fs.promises.rm(tmp, { force: true }); throw e; }
        // Elle est gardée même si Jellyfin ne répond pas
        let jellyfin = true;
        try { await global.panneauPlugins.cine.nouveauFichier(dest); } catch (e) { jellyfin = false; console.error('[rebassed] Jellyfin : ' + e.message); }
        return { nom: path.basename(dest), jellyfin };
      }) },
    },
    async status() { return { pret: fs.existsSync(DOSSIER), occupe }; },
    // GET  /f/rebassed/son?essai=<id>&f=<avant.mp3…> ou &f=chanson.flac pour la télécharger
    // POST /f/rebassed/ajouter?nom=<fichier> et /f/rebassed/ma-voix : le contenu du fichier
    async fichier(req, res, url) {
      const quoi = url.pathname.split('/')[3];
      if (req.method === 'POST') {
        try {
          await menage();
          if (quoi === 'ma-voix') {
            const f = path.join(CACHE, crypto.randomUUID() + '.voix');
            await recevoir(req, f);
            try { await preparerVoix(f); } finally { await fs.promises.rm(f, { force: true }); }
            garderVoix('moi');
            return repondre(res, 200, { ok: true, result: listeVoix() });
          }
          const nom = path.basename(url.searchParams.get('nom') || '');
          if (quoi !== 'ajouter' || !SONS.test(nom)) throw new Error('Ce n\'est pas un fichier de musique que je connais.');
          const id = crypto.randomUUID(), fichier = path.join(CACHE, id + path.extname(nom).toLowerCase());
          await recevoir(req, fichier);
          sources.set(id, { fichier, nom: path.parse(nom).name });
          return repondre(res, 200, { ok: true, result: { id } });
        } catch (e) { req.resume(); return repondre(res, 400, { ok: false, error: e.message }); }
      }
      const f = url.searchParams.get('f');
      if (quoi === 'son' && essai && url.searchParams.get('essai') === essai.id) {
        if (A_ECOUTER.has(f)) return servir(req, res, path.join(essai.dossier, f), 'audio/mpeg');
        if (f === 'chanson.flac') return servir(req, res, path.join(essai.dossier, f), 'audio/flac', essai.nom + '.flac');
      }
      res.writeHead(404); res.end();
    },
  };
};
