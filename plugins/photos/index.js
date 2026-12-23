// Photos : montre un dossier de photos du serveur (par défaut ~/Photos), protégé par un mot de passe.
// Les vignettes et les grandes versions (JPEG) sont faites avec ImageMagick et gardées dans ~/.cache/panneau-photos,
// pour que la tablette n'ait jamais à ouvrir une photo de 10 Mo. Les HEIC de l'iPhone sont convertis aussi.
// On peut envoyer des photos depuis le panneau (ex. ouvert dans Safari sur l'iPhone).
// Réglages gardés dans photos.json : { mdp (haché), sel }.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const commande = require('../../outils/commande');

const ROOT = path.join(__dirname, '..', '..');
const FICHIER = path.join(ROOT, 'photos.json');
const IMAGES = /\.(jpe?g|png|gif|webp|heic|heif|bmp|tiff?)$/i;
const VIDEOS = /\.(mp4|mov|m4v|webm)$/i;

module.exports = (cfg) => {
  if (fs.existsSync('/system/build.prop')) return null;   // pas sur la tablette Android
  const DOSSIER = path.resolve(String(cfg.dossier || path.join(os.homedir(), 'Photos')).replace(/^~(?=\/|$)/, os.homedir()));
  const CACHE = path.join(os.homedir(), '.cache', 'panneau-photos');
  try { fs.mkdirSync(DOSSIER, { recursive: true }); } catch (e) {}
  try { fs.mkdirSync(CACHE, { recursive: true }); } catch (e) {}

  let reg = { mdp: '', sel: '' };
  try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) {}
  const sauver = () => { try { fs.writeFileSync(FICHIER, JSON.stringify(reg), { mode: 0o600 }); } catch (e) {} };
  const hacher = (m, sel) => crypto.scryptSync(String(m), sel, 32).toString('hex');

  // Jetons d'ouverture (gardés en mémoire, 12 h)
  const jetons = {};
  const nouveauJeton = () => { const j = crypto.randomBytes(18).toString('hex'); jetons[j] = Date.now() + 12 * 3600e3; return j; };
  const jetonValide = j => !!(j && jetons[j] && jetons[j] > Date.now());
  let essais = 0, bloqueJusqua = 0;

  // Chemin relatif → chemin réel, sans jamais sortir du dossier Photos
  function reel(rel) {
    const p = path.resolve(DOSSIER, '.' + path.sep + String(rel || '').replace(/\\/g, '/').replace(/^\/+/, ''));
    if (p !== DOSSIER && !p.startsWith(DOSSIER + path.sep)) throw new Error('Chemin refusé');
    return p;
  }

  let magick = null;
  function outil() {
    if (magick !== null) return Promise.resolve(magick);
    return new Promise(resolve => execFile(commande('magick'), ['-version'], err => {
      if (!err) return resolve(magick = commande('magick'));
      execFile(commande('convert'), ['-version'], err2 => resolve(magick = err2 ? '' : commande('convert')));
    }));
  }
  // File d'attente : 2 conversions à la fois (la Z200 reste fluide)
  const enCours = {}, file = [];
  let actifs = 0;
  function suivant() {
    while (actifs < 2 && file.length) {
      const t = file.shift(); actifs++;
      t().then(() => { actifs--; suivant(); }, () => { actifs--; suivant(); });
    }
  }
  function version(src, taille) {
    const st = fs.statSync(src);
    const cle = crypto.createHash('sha256').update(src + '|' + st.size + '|' + st.mtimeMs + '|' + taille).digest('hex');
    const dest = path.join(CACHE, cle + '.jpg');
    if (fs.existsSync(dest)) return Promise.resolve(dest);
    if (enCours[dest]) return enCours[dest];
    enCours[dest] = new Promise((resolve, reject) => {
      file.push(() => outil().then(m => new Promise(fin => {
        if (!m) { reject(new Error('ImageMagick manque')); return fin(); }
        const args = [src + '[0]', '-auto-orient', '-thumbnail', taille + 'x' + taille + '>', '-quality', '82', dest + '.tmp.jpg'];
        execFile(m, args, { timeout: 120000 }, err => {
          delete enCours[dest];
          if (err) { reject(err); return fin(); }
          try { fs.renameSync(dest + '.tmp.jpg', dest); resolve(dest); } catch (e) { reject(e); }
          fin();
        });
      })));
      suivant();
    });
    return enCours[dest];
  }

  // ---- Vidéos : la Z200 fait une version légère (720p, H.264, 30 i/s) que la tablette peut lire ----
  // Une conversion à la fois, gardée dans le cache. etatsVideo[dest] = { pct, erreur }
  const etatsVideo = {}, fileVideo = [];
  let videoActive = false;
  function cleVideo(src) {
    const st = fs.statSync(src);
    return path.join(CACHE, crypto.createHash('sha256').update(src + '|' + st.size + '|' + st.mtimeMs + '|v720').digest('hex') + '.mp4');
  }
  function videoSuivante() {
    if (videoActive || !fileVideo.length) return;
    const { src, dest } = fileVideo.shift();
    if (fs.existsSync(dest)) return videoSuivante();
    videoActive = true;
    const etat = etatsVideo[dest] = { pct: 0, erreur: '' };
    const args = ['-hide_banner', '-nostdin', '-y', '-i', src, '-vf', "scale='min(1280,iw)':-2,fps=30", '-c:v', 'libx264', '-preset', 'veryfast',
      '-crf', '26', '-profile:v', 'main', '-level', '3.1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
      '-movflags', '+faststart', '-progress', 'pipe:1', dest + '.tmp.mp4'];
    let duree = 0, err = '';
    const p = spawn(commande('ffmpeg'), args);
    p.stderr.on('data', d => {
      err = (err + d).slice(-2000);
      const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(err);
      if (m && !duree) duree = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
    });
    p.stdout.on('data', d => {
      const m = /out_time_us=(\d+)/.exec(String(d));
      if (m && duree) etat.pct = Math.min(99, Math.round(+m[1] / 1e6 / duree * 100));
    });
    p.on('error', () => { etat.erreur = 'ffmpeg manque sur le serveur (sudo apt install ffmpeg)'; });
    p.on('close', code => {
      videoActive = false;
      if (code === 0) { try { fs.renameSync(dest + '.tmp.mp4', dest); delete etatsVideo[dest]; } catch (e) { etat.erreur = e.message; } }
      else { try { fs.unlinkSync(dest + '.tmp.mp4'); } catch (e) {} if (!etat.erreur) etat.erreur = 'Conversion impossible'; }
      videoSuivante();
    });
  }
  function videoLegere(src, enPremier) {
    const dest = cleVideo(src);
    if (fs.existsSync(dest)) return { pret: true, dest };
    const e = etatsVideo[dest];
    if (e && e.erreur) return { pret: false, erreur: e.erreur };
    if (!e) {
      etatsVideo[dest] = { pct: 0, erreur: '', attente: true };
      fileVideo[enPremier ? 'unshift' : 'push']({ src, dest });
    } else if (enPremier) {
      const i = fileVideo.findIndex(x => x.dest === dest);
      if (i > 0) fileVideo.unshift(fileVideo.splice(i, 1)[0]);
    }
    videoSuivante();
    const x = etatsVideo[dest] || {};
    return { pret: false, pct: x.pct || 0, attente: !!x.attente && !(videoActive && x.pct) };
  }
  // Vignette d'une vidéo : une image prise à 1 seconde
  function vignetteVideo(src) {
    const st = fs.statSync(src);
    const dest = path.join(CACHE, crypto.createHash('sha256').update(src + '|' + st.size + '|' + st.mtimeMs + '|vv').digest('hex') + '.jpg');
    if (fs.existsSync(dest)) return Promise.resolve(dest);
    if (enCours[dest]) return enCours[dest];
    enCours[dest] = new Promise((resolve, reject) => {
      file.push(() => new Promise(fin => {
        execFile(commande('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-ss', '1', '-i', src, '-frames:v', '1', '-vf', "scale='min(360,iw)':-2", dest + '.tmp.jpg'], { timeout: 60000 }, err => {
          delete enCours[dest];
          if (err) { reject(err); return fin(); }
          try { fs.renameSync(dest + '.tmp.jpg', dest); resolve(dest); } catch (e) { reject(e); }
          fin();
        });
      }));
      suivant();
    });
    return enCours[dest];
  }

  function lister(rel) {
    const d = reel(rel);
    const dossiers = [], photos = [];
    fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
      if (e.name.charAt(0) === '.') return;
      const r = path.relative(DOSSIER, path.join(d, e.name)).split(path.sep).join('/');
      if (e.isDirectory()) {
        let n = 0, couverture = '';
        try { fs.readdirSync(path.join(d, e.name)).forEach(f => { if (IMAGES.test(f)) { n++; if (!couverture) couverture = r + '/' + f; } }); } catch (x) {}
        dossiers.push({ nom: e.name, chemin: r, n, couverture });
      } else if (e.isFile() && (IMAGES.test(e.name) || VIDEOS.test(e.name))) {
        let t = 0; try { t = fs.statSync(path.join(d, e.name)).mtimeMs; } catch (x) {}
        photos.push({ nom: e.name, chemin: r, t: Math.round(t), video: VIDEOS.test(e.name) });
        if (VIDEOS.test(e.name)) { try { videoLegere(path.join(d, e.name), false); } catch (x) {} }   // préparée d'avance
      }
    });
    dossiers.sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
    photos.sort((a, b) => b.t - a.t);
    return { dossier: path.relative(DOSSIER, d).split(path.sep).join('/'), dossiers, photos };
  }

  function exiger(j) { if (!jetonValide(j)) throw new Error('Mot de passe requis'); }

  return {
    name: 'Photos',
    icon: '🖼️',
    actions: {
      motdepasse: { label: 'Choisir le mot de passe', run: async ({ nouveau, ancien }) => {
        nouveau = String(nouveau || '');
        if (nouveau.length < 4) throw new Error('Au moins 4 caractères');
        if (reg.mdp) {
          const a = Buffer.from(hacher(ancien || '', reg.sel), 'hex');
          if (!crypto.timingSafeEqual(a, Buffer.from(reg.mdp, 'hex'))) throw new Error('Ancien mot de passe incorrect');
        }
        reg.sel = crypto.randomBytes(16).toString('hex');
        reg.mdp = hacher(nouveau, reg.sel);
        sauver();
        return { jeton: nouveauJeton() };
      } },
      ouvrir: { label: 'Ouvrir', run: async ({ mdp }) => {
        if (!reg.mdp) throw new Error('Choisis d\'abord un mot de passe');
        if (Date.now() < bloqueJusqua) throw new Error('Trop d\'essais. Réessaie dans quelques minutes.');
        const a = Buffer.from(hacher(mdp || '', reg.sel), 'hex');
        if (!crypto.timingSafeEqual(a, Buffer.from(reg.mdp, 'hex'))) {
          if (++essais >= 5) { essais = 0; bloqueJusqua = Date.now() + 5 * 60000; }
          throw new Error('Mauvais mot de passe');
        }
        essais = 0;
        return { jeton: nouveauJeton() };
      } },
      fermer: { label: 'Verrouiller', run: async ({ jeton }) => { delete jetons[jeton]; return true; } },
      video: { label: 'Vidéo pour la tablette', run: async ({ jeton, chemin }) => {
        exiger(jeton);
        const src = reel(chemin);
        if (!VIDEOS.test(src) || !fs.existsSync(src)) throw new Error('Vidéo introuvable');
        const r = videoLegere(src, true);
        delete r.dest;
        return r;
      } },
      liste: { label: 'Lister', run: async ({ jeton, dossier }) => { exiger(jeton); return lister(dossier); } },
      nouveauDossier: { label: 'Nouveau dossier', run: async ({ jeton, dossier, nom }) => {
        exiger(jeton);
        nom = String(nom || '').trim();
        if (!nom || /[\/\\]|^\./.test(nom) || nom.length > 80) throw new Error('Nom invalide');
        fs.mkdirSync(path.join(reel(dossier), nom), { recursive: true });
        return true;
      } },
    },
    // Pour le plugin sortie : le son seul de la version légère d'une vidéo ('' si la vidéo est muette)
    async sonVideo(jeton, chemin) {
      exiger(jeton);
      const src = reel(chemin);
      if (!VIDEOS.test(src) || !fs.existsSync(src)) throw new Error('Vidéo introuvable');
      const v = videoLegere(src, true);
      if (!v.pret) throw new Error('La vidéo n\'est pas prête');
      const dest = v.dest.replace(/\.mp4$/, '.m4a');
      if (fs.existsSync(dest)) return dest;
      const tmp = dest + '.' + crypto.randomBytes(4).toString('hex') + '.m4a';
      const err = await new Promise(r => execFile(commande('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-i', v.dest, '-vn', '-c:a', 'copy', '-movflags', '+faststart', tmp],
        { timeout: 60000 }, (e, sortie, journal) => r(e ? String(journal) : null)));
      if (err === null) { fs.renameSync(tmp, dest); return dest; }
      try { fs.unlinkSync(tmp); } catch (e) { /* ffmpeg n'a rien écrit */ }
      if (/does not contain any stream/.test(err)) return '';
      throw new Error('Impossible de sortir le son de la vidéo');
    },
    async status() {
      return { mdpChoisi: !!reg.mdp, dossier: DOSSIER };
    },
    // Fichiers : /f/photos/vignette?c=…&j=…  /f/photos/grande?…  /f/photos/original?…  et POST /f/photos/envoyer?d=…&nom=…&j=…
    async fichier(req, res, url) {
      const j = url.searchParams.get('j');
      if (!jetonValide(j)) { res.writeHead(401); return res.end('Mot de passe requis'); }
      const quoi = url.pathname.split('/')[3];
      try {
        if (quoi === 'envoyer' && req.method === 'POST') {
          const nom = path.basename(String(url.searchParams.get('nom') || ''));
          if (!nom || nom.charAt(0) === '.' || !(IMAGES.test(nom) || VIDEOS.test(nom))) { res.writeHead(400); return res.end('Type de fichier refusé'); }
          let dest = path.join(reel(url.searchParams.get('d')), nom);
          for (let i = 2; fs.existsSync(dest); i++) dest = dest.replace(/( \(\d+\))?(\.\w+)$/, ' (' + i + ')$2');
          const tmp = dest + '.envoi';
          const f = fs.createWriteStream(tmp);
          req.pipe(f);
          f.on('finish', () => { fs.renameSync(tmp, dest); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); });
          f.on('error', () => { try { fs.unlinkSync(tmp); } catch (e) {} res.writeHead(500); res.end('Erreur'); });
          return;
        }
        const src = reel(url.searchParams.get('c'));
        if (!fs.statSync(src).isFile()) throw new Error('pas un fichier');
        let envoi = src;
        if (quoi === 'vignette' && IMAGES.test(src)) envoi = await version(src, 360);
        else if (quoi === 'vignette' && VIDEOS.test(src)) envoi = await vignetteVideo(src);
        else if (quoi === 'video' && VIDEOS.test(src)) {
          const r = videoLegere(src, true);
          if (!r.pret) { res.writeHead(409, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(r)); }
          envoi = r.dest;
        }
        else if (quoi === 'grande' && IMAGES.test(src)) envoi = await version(src, 1600);
        else if (quoi !== 'original') { res.writeHead(400); return res.end(); }
        const st = fs.statSync(envoi);
        const ext = path.extname(envoi).toLowerCase();
        const type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
          '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' }[ext] || 'application/octet-stream';
        // Vidéos : envoi par morceaux (Range) pour pouvoir avancer dans la vidéo
        const plage = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
        if (plage) {
          const debut = plage[1] ? +plage[1] : 0, fin = plage[2] ? Math.min(+plage[2], st.size - 1) : st.size - 1;
          res.writeHead(206, { 'Content-Type': type, 'Content-Range': 'bytes ' + debut + '-' + fin + '/' + st.size, 'Content-Length': fin - debut + 1, 'Accept-Ranges': 'bytes' });
          return fs.createReadStream(envoi, { start: debut, end: fin }).pipe(res);
        }
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' });
        fs.createReadStream(envoi).pipe(res);
      } catch (e) {
        if (!res.headersSent) { res.writeHead(404); res.end('Introuvable'); }
      }
    },
  };
};
