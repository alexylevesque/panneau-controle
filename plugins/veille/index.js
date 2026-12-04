// Écran de veille : photos d'un album partagé iCloud (avec « Site web public » activé).
// Le lien de l'album est gardé dans veille.json. Les photos sont téléchargées sur la tablette
// (public/veille/) parce que les liens d'Apple expirent après quelques heures.
const https = require('https');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const FICHIER = path.join(ROOT, 'veille.json');
const DOSSIER = path.join(ROOT, 'public', 'veille');
const MAX_PHOTOS = 300;

let etat = { album: '', nom: '', photos: [], majLe: 0, erreur: '' };
try { etat = Object.assign(etat, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) {}
function sauver() { try { fs.writeFileSync(FICHIER, JSON.stringify(etat)); } catch (e) {} }

function post(hote, chemin, corps) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(corps);
    const req = https.request({ host: hote, path: chemin, method: 'POST', timeout: 15000,
      headers: { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let d = ''; res.on('data', c => (d += c));
      res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ code: res.statusCode, json: j }); });
    });
    req.on('error', reject).on('timeout', function () { this.destroy(new Error('Apple ne répond pas')); });
    req.end(data);
  });
}

function telecharger(url, dest) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 30000 }, res => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const tmp = dest + '.part', f = fs.createWriteStream(tmp);
      res.pipe(f);
      f.on('finish', () => f.close(() => { fs.renameSync(tmp, dest); resolve(); }));
      f.on('error', reject);
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')); });
  });
}

// Le « jeton » de l'album est ce qui suit le # dans le lien : https://www.icloud.com/sharedalbum/#B0aBcD…
function jeton(lien) { const m = String(lien || '').match(/#([A-Za-z0-9]+)/); return m ? m[1] : ''; }
function serveur(tok) {
  const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const n = s => s.split('').reduce((a, c) => a * 62 + B62.indexOf(c), 0);
  const p = tok[0] === 'A' ? n(tok[1]) : n(tok.substring(1, 3));
  return 'p' + (p < 10 ? '0' : '') + p + '-sharedstreams.icloud.com';
}

let enCours = null;
async function synchroniser() {
  const tok = jeton(etat.album);
  if (!tok) throw new Error("Pas d'album choisi");
  let hote = serveur(tok);
  let r = await post(hote, '/' + tok + '/sharedstreams/webstream', { streamCtag: null });
  if (r.code === 330 && r.json && r.json['X-Apple-MMe-Host']) {
    hote = String(r.json['X-Apple-MMe-Host']);
    if (!/^p\d+-sharedstreams\.icloud\.com$/.test(hote)) throw new Error('Réponse inattendue d\'Apple');
    r = await post(hote, '/' + tok + '/sharedstreams/webstream', { streamCtag: null });
  }
  if (r.code !== 200 || !r.json) throw new Error("Album introuvable : vérifie que « Site web public » est activé");
  const nom = r.json.streamName || '';
  // Seulement les photos (pas les vidéos), les plus récentes d'abord
  const photos = (r.json.photos || []).filter(p => p.mediaAssetType !== 'video' && p.derivatives).slice(-MAX_PHOTOS).reverse();
  // Pour chaque photo, la plus grande version qui ne dépasse pas ~2000 px (assez pour l'écran de la tablette)
  const choix = photos.map(p => {
    const ds = Object.values(p.derivatives).filter(d => d && d.checksum);
    ds.sort((a, b) => (+a.width || 0) - (+b.width || 0));
    const bon = ds.filter(d => Math.max(+d.width || 0, +d.height || 0) <= 2100).pop() || ds[0];
    // La « somme » sert de nom de fichier : seulement des lettres et des chiffres
    return bon && /^[A-Za-z0-9]{1,80}$/.test(bon.checksum) ? { guid: p.photoGuid, sum: bon.checksum } : null;
  }).filter(Boolean);
  fs.mkdirSync(DOSSIER, { recursive: true });
  const manquantes = choix.filter(c => !fs.existsSync(path.join(DOSSIER, c.sum + '.jpg')));
  for (let i = 0; i < manquantes.length; i += 25) {
    const lot = manquantes.slice(i, i + 25);
    const u = await post(hote, '/' + tok + '/sharedstreams/webasseturls', { photoGuids: lot.map(c => c.guid) });
    const items = (u.json && u.json.items) || {};
    for (const c of lot) {
      const it = items[c.sum];
      // Les photos viennent seulement des serveurs d'Apple
      if (!it || !/^[\w.-]+\.(icloud-content|icloud|apple)\.com$/.test(String(it.url_location)) || String(it.url_path).charAt(0) !== '/') continue;
      try { await telecharger('https://' + it.url_location + it.url_path, path.join(DOSSIER, c.sum + '.jpg')); } catch (e) {}
    }
  }
  // On efface les photos retirées de l'album
  const garder = {}; choix.forEach(c => { garder[c.sum + '.jpg'] = 1; });
  try { fs.readdirSync(DOSSIER).forEach(f => { if (!garder[f]) fs.unlinkSync(path.join(DOSSIER, f)); }); } catch (e) {}
  etat.nom = nom;
  etat.photos = choix.filter(c => fs.existsSync(path.join(DOSSIER, c.sum + '.jpg'))).map(c => '/veille/' + c.sum + '.jpg');
  etat.majLe = Date.now(); etat.erreur = '';
  sauver();
}
function lancer() {
  if (enCours || !etat.album) return enCours;
  enCours = synchroniser().catch(e => { etat.erreur = e.code ? "Pas d'Internet pour aller chercher les photos" : e.message; sauver(); }).then(() => { enCours = null; });
  return enCours;
}
// Nouvelles photos de l'album : on regarde toutes les heures
setTimeout(lancer, 5000);
setInterval(lancer, 60 * 60 * 1000);

module.exports = () => ({
  name: 'Veille',
  icon: '🖼️',
  actions: {
    album: {
      label: "Choisir l'album",
      run: async ({ lien }) => {
        if (!jeton(lien)) throw new Error("Ce n'est pas un lien d'album partagé iCloud (il doit contenir un #)");
        etat.album = String(lien).trim(); etat.nom = ''; etat.photos = []; etat.erreur = '';
        sauver();
        await lancer();
        if (etat.erreur) throw new Error(etat.erreur);
        return { message: etat.photos.length + ' photos de « ' + etat.nom + ' »' };
      },
    },
  },
  async status() {
    return { album: !!etat.album, nom: etat.nom, photos: etat.photos, erreur: etat.erreur,
      texte: !etat.album ? 'Aucun album' : etat.erreur ? etat.erreur : etat.photos.length + ' photos · ' + etat.nom };
  },
});
