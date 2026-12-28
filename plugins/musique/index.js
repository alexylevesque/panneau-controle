// Musique : montre le dossier de musique de la Z200 (/mnt/musique) comme une clé USB, avec les pochettes. Pour regarder seulement :
// rien n'est joué, changé ni effacé. Une tuile = un dossier qui contient des chansons, avec son cover.jpg.
// Un album à plusieurs disques est une seule tuile : dedans, on voit ses dossiers CD1 et CD2, puis on entre dans un disque.
// Seuls les fichiers trouvés en lisant le dossier peuvent être demandés, et ce qui commence par un point (.import) est ignoré.
// Les petites images sont faites avec ffmpeg et gardées dans ~/.cache/panneau-musique.
// Réglage possible dans config.json : "musique": { "dossier": "/mnt/musique" }
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const commande = require('../../outils/commande');

const SONS = /\.(mp3|flac|m4a|aac|ogg|opus|wma|wav|aiff?|ape|wv)$/i;
const POCHETTE = /^cover\.(jpe?g|png)$/i;
const IMAGE = /\.(jpe?g|png)$/i;
const DISQUE = /^(cd|dis[ck]|disque) ?\d{1,2}$/i;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
// Le disque gris que la tour met quand elle n'a rien trouvé : ce n'est pas une vraie pochette
const DISQUES_GRIS = ['/usr/local/share/importer-musique/album.jpg', path.join(__dirname, '..', '..', 'serveur', 'musique', 'album.jpg')]
  .map(f => { try { return fs.readFileSync(f); } catch (e) { return null; } }).filter(Boolean);
const FRAIS = 30000;        // la liste est relue si elle est plus vieille que ça
const TAILLE = 360;         // pixels
const EN_MEME_TEMPS = 3;    // images faites à la fois : la Z200 reste fluide

const ordre = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
const simple = t => t.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

// Un dossier d'artiste a ses chansons seules : « Queen/Queen », ou « Queen/Queen (solo) » s'il a aussi un album à son nom.
// Solo, Rebassed et Humour sont directement à la racine, ou « Humour/Humour ». Tout le reste est un album.
// Les chansons d'un album ont leur numéro devant (« 01 Titre ») : un album qui porte le nom de l'artiste n'est donc pas pris pour son dossier.
function estArtiste(d, dossiers) {
  if (!d.dans) return true;
  const nom = simple(d.nom), artiste = simple(d.dans);
  if (nom === artiste + ' (solo)') return true;
  if (nom !== artiste || d.disques.length || dossiers.has(d.chemin + ' (solo)')) return false;
  return d.chansons.filter(c => /^\d{2,3} /.test(c)).length <= d.chansons.length / 2;
}

async function estGris(fichier, taille) {
  const pareils = DISQUES_GRIS.filter(g => g.length === taille);
  if (!pareils.length) return false;
  const image = await fs.promises.readFile(fichier).catch(() => null);
  return !!image && pareils.some(g => g.equals(image));
}

// Tous les dossiers qui contiennent directement des chansons ou des disques, peu importe leur profondeur
async function parcourir(racine) {
  const dossiers = new Map();
  async function lire(rel) {
    const complet = path.join(racine, rel);
    let entrees;
    try { entrees = await fs.promises.readdir(complet, { withFileTypes: true }); }
    catch (e) {
      if (!rel) throw e;
      return;                // dossier déplacé par le rangement pendant qu'on lit
    }
    const visibles = entrees.filter(e => !e.name.startsWith('.'));
    const fichiers = visibles.filter(e => e.isFile()).map(e => e.name);
    const chansons = fichiers.filter(f => SONS.test(f)).sort(ordre.compare);
    const sous = visibles.filter(e => e.isDirectory()).map(e => e.name).sort(ordre.compare);
    for (const s of sous) await lire(path.join(rel, s));
    if (!rel) return;
    const disques = sous.filter(s => DISQUE.test(s)).map(s => path.join(rel, s)).filter(c => dossiers.has(c));
    if (!chansons.length && !disques.length) return;
    disques.forEach(c => { dossiers.get(c).disque = true; });
    const dans = path.dirname(rel), nom = path.basename(rel);
    // L'image d'un disque peut porter un autre nom que cover
    const pochette = fichiers.find(f => POCHETTE.test(f)) || (DISQUE.test(nom) && fichiers.find(f => IMAGE.test(f))) || '';
    const stat = await fs.promises.stat(path.join(complet, pochette)).catch(() => null);
    const gris = !!pochette && !!stat && await estGris(path.join(complet, pochette), stat.size);
    dossiers.set(rel, { gris, chemin: rel, nom, dans: dans === '.' ? '' : dans, chansons, disques, disque: false, pochette, version: stat ? Math.round(stat.mtimeMs) : 0 });
  }
  await lire('');
  return dossiers;
}

module.exports = (cfg) => {
  if (fs.existsSync('/system/build.prop')) return null;   // pas sur la tablette Android
  const DOSSIER = path.resolve(cfg.dossier || '/mnt/musique');
  const CACHE = path.join(os.homedir(), '.cache', 'panneau-musique');

  let index = new Map(), lu = 0, lecture = null;
  function relire() {
    lecture ??= parcourir(DOSSIER).then(d => { index = d; lu = Date.now(); }).finally(() => { lecture = null; });
    return lecture;
  }
  async function aJour() {
    if (Date.now() - lu > FRAIS) await relire();
    return index;
  }
  async function trouver(chemin) {
    const d = index.get(chemin) || (await aJour()).get(chemin);
    if (!d) throw new Error('Ce dossier a changé de place. Reviens à la liste.');
    return d;
  }

  // ---- Petites images : la dernière demandée passe en premier (c'est celle qui est à l'écran) ----
  const enCours = new Map(), attente = [];
  let actifs = 0;
  function suivant() {
    while (actifs < EN_MEME_TEMPS && attente.length) {
      actifs++;
      attente.pop()().finally(() => { actifs--; suivant(); });
    }
  }
  // Un PNG reste un PNG, pour garder le fond transparent des disques. On regarde le contenu : un PNG peut s'appeler cover.jpg.
  async function estPng(source) {
    const f = await fs.promises.open(source);
    try { return (await f.read(Buffer.alloc(4), 0, 4, 0)).buffer.equals(PNG); }
    finally { await f.close(); }
  }
  async function reduire(source, dest) {
    const tmp = dest + '.tmp', png = await estPng(source);
    const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...(png ? ['-f', 'png_pipe'] : []), '-i', source, '-map', '0:v:0', '-frames:v', '1',
      '-vf', `scale=${TAILLE}:${TAILLE}:force_original_aspect_ratio=decrease`, ...(png ? ['-c:v', 'png', '-f', 'image2pipe'] : ['-q:v', '4', '-f', 'mjpeg']), tmp];
    return new Promise((resolve, reject) => {
      execFile(commande('ffmpeg'), args, { timeout: 30000 }, err => {
        if (err && (err.killed || err.code === 'ENOENT')) return reject(err);
        // Pas d'image dans cette chanson : un fichier vide le retient, pour ne pas la rouvrir chaque fois
        const fini = err ? fs.promises.writeFile(dest, '') : fs.promises.rename(tmp, dest);
        fini.then(() => resolve(dest), reject);
      });
    });
  }
  async function vignette(source) {
    const st = await fs.promises.stat(source);
    const dest = path.join(CACHE, crypto.createHash('sha256').update([source, st.size, st.mtimeMs, TAILLE].join('|')).digest('hex'));
    if (fs.existsSync(dest)) return dest;
    if (!enCours.has(dest)) {
      await fs.promises.mkdir(CACHE, { recursive: true });
      // Une autre demande a pu commencer la même image pendant la ligne d'avant
      if (!enCours.has(dest)) {
        enCours.set(dest, new Promise((resolve, reject) => {
          attente.push(() => reduire(source, dest).then(resolve, reject).finally(() => enCours.delete(dest)));
        }));
        suivant();
      }
    }
    return enCours.get(dest);
  }

  const compter = d => d.disques.reduce((n, c) => n + (index.get(c)?.chansons.length || 0), d.chansons.length);
  const resume = d => ({ artiste: estArtiste(d, index), chemin: d.chemin, nom: d.nom, dans: d.dans, n: compter(d), pochette: d.pochette, gris: d.gris, v: d.version });

  return {
    name: 'Musique',
    icon: '🎵',
    actions: {
      dossiers: { label: 'Les dossiers', run: async () => {
        const l = [...(await aJour()).values()].filter(d => !d.disque).sort((a, b) => ordre.compare(a.nom, b.nom) || ordre.compare(a.dans, b.dans));
        return l.map(resume);
      } },
      ouvrir: { label: 'Ouvrir un dossier', run: async ({ chemin }) => {
        const d = await trouver(String(chemin));
        return { ...resume(d), chansons: d.chansons, disques: d.disques.map(c => index.get(c)).filter(Boolean).map(resume) };
      } },
      // Les dossiers qui ont une chanson de ce nom
      chercher: { label: 'Chercher une chanson', run: async ({ texte }) => {
        const mots = simple(String(texte || '')).split(/\s+/).filter(Boolean);
        if (!mots.length) return [];
        return [...(await aJour()).values()].filter(d => d.chansons.some(c => { const s = simple(c); return mots.every(m => s.includes(m)); }))
          .map(d => (d.disque ? path.dirname(d.chemin) : d.chemin));
      } },
    },
    async status() { return { pret: fs.existsSync(DOSSIER) }; },
    // /f/musique/vignette?d=<dossier>&f=<fichier> : la pochette, ou l'image qui est dans une chanson
    async fichier(req, res, url) {
      let image = '';
      try {
        const d = await trouver(url.searchParams.get('d'));
        const f = url.searchParams.get('f');
        const nom = f === d.pochette ? d.pochette : d.chansons.find(c => c === f);
        if (nom) image = await vignette(path.join(DOSSIER, d.chemin, nom));
      } catch (e) { console.error('[musique] ' + e.message); }
      const data = image ? await fs.promises.readFile(image).catch(() => '') : '';
      if (!data.length) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': data.subarray(0, 4).equals(PNG) ? 'image/png' : 'image/jpeg', 'Content-Length': data.length, 'Cache-Control': 'private, max-age=604800' });
      res.end(data);
    },
  };
};
