// Écran de veille : photos d'un album partagé iCloud (avec « Site web public » activé).
// Le lien de l'album est gardé dans veille.json. Les photos sont téléchargées sur la tablette
// (public/veille/) parce que les liens d'Apple expirent après quelques heures.
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..');
const FICHIER = path.join(ROOT, 'veille.json');
const DOSSIER = path.join(ROOT, 'public', 'veille');
const MAX_PHOTOS = 300;
// Côté le plus long d'une photo pour qu'elle reste nette en plein écran sur l'iPad
const ASSEZ_GRAND = 1900;

let etat = { album: '', nom: '', photos: [], majLe: 0, erreur: '', apres: 5, photo: 30 };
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

// Deux sortes de liens d'album partagé :
//  - ancien : https://www.icloud.com/sharedalbum/#B0aBcD…   (le « jeton » suit le #)
//  - nouveau (iOS 18 et plus) : https://photos.icloud.com/shared/album/0aBcD…
function nouveauJeton(lien) { const m = String(lien || '').match(/photos\.icloud\.com\/shared\/album\/([A-Za-z0-9_-]+)/); return m ? m[1] : ''; }
function jeton(lien) { const m = String(lien || '').match(/#([A-Za-z0-9]+)/); return m ? m[1] : ''; }
function lienValide(lien) { return !!(jeton(lien) || nouveauJeton(lien)); }

// POST JSON vers une adresse complète (pour CloudKit, le service d'Apple derrière les nouveaux liens)
// Seulement vers les serveurs CloudKit d'Apple
function postUrl(url, corps) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), data = JSON.stringify(corps);
    if (u.protocol !== 'https:' || !/^(p\d+-)?ckdatabasews\.icloud\.com$/.test(u.hostname)) return reject(new Error("Réponse inattendue d'Apple"));
    const req = https.request({ host: u.hostname, port: 443, path: u.pathname + u.search, method: 'POST', timeout: 20000,
      headers: { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let d = ''; res.on('data', c => (d += c));
      res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} resolve({ code: res.statusCode, json: j }); });
    });
    req.on('error', reject).on('timeout', function () { this.destroy(new Error('Apple ne répond pas')); });
    req.end(data);
  });
}

// Nouveaux liens : on demande à CloudKit l'accès public à l'album, puis la liste des photos (CPLAsset + CPLMaster).
// Les liens de téléchargement expirent après ~20 min : on télécharge tout de suite.
async function synchroniserNouveau(tok) {
  const qs = 'remapEnums=true&getCurrentSyncToken=true&sharing_url_key=' + encodeURIComponent(tok);
  const r = await postUrl('https://ckdatabasews.icloud.com/database/1/com.apple.photos.cloud/production/public/records/resolve?' + qs,
    { shortGUIDs: [{ value: tok }] });
  const res = r.json && r.json.results && r.json.results[0];
  const codeErr = res && res.serverErrorCode;
  if (r.code === 404 || codeErr === 'NOT_FOUND' || codeErr === 'BAD_REQUEST') throw new Error('Album introuvable : vérifie le lien (' + (codeErr || r.code) + ')');
  if (r.code !== 200 || !res || codeErr) {
    console.error('[veille] CloudKit resolve', r.code, JSON.stringify(r.json || '').slice(0, 300));
    throw new Error("Apple refuse l'album (" + (codeErr || 'code ' + r.code) + ')');
  }
  const acces = res.anonymousPublicAccess || {};
  if (res.requireAppleLogin || !acces.token || !acces.databasePartition) throw new Error("L'album n'est pas public : active « Site web public » dans l'album");
  const part = String(acces.databasePartition).replace(/\/$/, '');
  if (!/^https:\/\/[\w-]*ckdatabasews\.icloud\.com(:443)?$/.test(part)) throw new Error("Réponse inattendue d'Apple");
  const nom = (res.share && res.share.fields && res.share.fields['cloudkit.title'] && res.share.fields['cloudkit.title'].value) || '';
  const base = part + '/database/1/com.apple.photos.cloud/production/shared/changes/zone?' + qs + '&publicAccessAuthToken=' + encodeURIComponent(acces.token);
  const cles = ['masterRef', 'assetDate', 'isHidden', 'originalOrientation',
    'resJPEGMedRes', 'resJPEGMedWidth', 'resJPEGMedHeight', 'resJPEGFullRes', 'resJPEGFullWidth', 'resJPEGFullHeight', 'resJPEGThumbRes'];
  let records = [], sync = null;
  for (let page = 0; page < 50; page++) {
    const zone = { zoneID: res.zoneID, resultsLimit: 200, desiredKeys: cles };
    if (sync) zone.syncToken = sync;
    const z = await postUrl(base, { zones: [zone] });
    const zr = z.json && z.json.zones && z.json.zones[0];
    if (!zr) { console.error('[veille] CloudKit zone', z.code, JSON.stringify(z.json || '').slice(0, 300)); throw new Error("Apple n'a pas donné la liste des photos (code " + z.code + ')'); }
    records = records.concat(zr.records || []);
    if (!zr.moreComing || !zr.syncToken || zr.syncToken === sync) break;
    sync = zr.syncToken;
  }
  const assets = {};
  records.forEach(x => {
    if (x.recordType === 'CPLAsset' && !x.deleted && x.fields && x.fields.masterRef) assets[x.fields.masterRef.value.recordName] = x;
  });
  const val = (f, k) => f[k] && f[k].value;
  let photos = records.filter(x => x.recordType === 'CPLMaster' && !x.deleted && x.fields).map(x => {
    const a = assets[x.recordName]; if (!a || val(a.fields, 'isHidden')) return null;
    const f = x.fields;
    // La version « Med » si elle est assez grande pour l'écran de l'iPad ; sinon la grande, sinon la miniature
    const med = Math.max(+val(f, 'resJPEGMedWidth') || 0, +val(f, 'resJPEGMedHeight') || 0);
    const cle = (val(f, 'resJPEGMedRes') && med >= ASSEZ_GRAND) ? 'resJPEGMedRes'
      : val(f, 'resJPEGFullRes') ? 'resJPEGFullRes' : val(f, 'resJPEGMedRes') ? 'resJPEGMedRes' : 'resJPEGThumbRes';
    const r = val(f, cle);
    if (!r || !r.downloadURL) return null;
    // La version choisie fait partie du nom : une photo trop petite déjà téléchargée est remplacée
    return { sum: crypto.createHash('sha256').update(String(x.recordName) + ':' + cle).digest('hex'), url: String(r.downloadURL).split('$' + '{f}').join('photo.jpg'),
      date: val(a.fields, 'assetDate') || 0 };
  }).filter(Boolean);
  photos.sort((p, q) => q.date - p.date);
  photos = photos.slice(0, MAX_PHOTOS);
  fs.mkdirSync(DOSSIER, { recursive: true });
  for (const ph of photos) {
    const dest = path.join(DOSSIER, ph.sum + '.jpg');
    if (fs.existsSync(dest)) continue;
    if (!/^https:\/\/[\w.-]+\.(icloud-content|icloud|apple)\.com\//.test(ph.url)) continue;
    try { await telecharger(ph.url, dest); } catch (e) {}
  }
  return { nom, sums: photos.map(p => p.sum) };
}
function serveur(tok) {
  const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const n = s => s.split('').reduce((a, c) => a * 62 + B62.indexOf(c), 0);
  const p = tok[0] === 'A' ? n(tok[1]) : n(tok.substring(1, 3));
  return 'p' + (p < 10 ? '0' : '') + p + '-sharedstreams.icloud.com';
}

let enCours = null;
async function synchroniser() {
  const nouveau = nouveauJeton(etat.album);
  if (nouveau) {
    const r = await synchroniserNouveau(nouveau);
    finir(r.nom, r.sums);
    return;
  }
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
  // Pour chaque photo, la plus petite version assez grande pour l'écran de l'iPad (sinon la plus grande).
  // Avant, on pouvait tomber sur la miniature quand Apple n'avait que la miniature et l'originale : c'était pixelisé.
  const choix = photos.map(p => {
    const ds = Object.values(p.derivatives).filter(d => d && d.checksum);
    const cote = d => Math.max(+d.width || 0, +d.height || 0);
    ds.sort((a, b) => cote(a) - cote(b));
    const bon = ds.find(d => cote(d) >= ASSEZ_GRAND) || ds[ds.length - 1];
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
  finir(nom, choix.map(c => c.sum));
}
function finir(nom, sums) {
  // On efface les photos retirées de l'album
  const garder = {}; sums.forEach(x => { garder[x + '.jpg'] = 1; });
  try { fs.readdirSync(DOSSIER).forEach(f => { if (!garder[f]) fs.unlinkSync(path.join(DOSSIER, f)); }); } catch (e) {}
  etat.nom = nom;
  etat.photos = sums.filter(x => fs.existsSync(path.join(DOSSIER, x + '.jpg'))).map(x => '/veille/' + x + '.jpg');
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
    // Délai avant la veille (minutes) et temps par photo (secondes)
    reglages: {
      label: 'Réglages de la veille',
      run: async ({ apres, photo }) => {
        if ([2, 5, 10].indexOf(+apres) > -1) etat.apres = +apres;
        if ([10, 30, 60].indexOf(+photo) > -1) etat.photo = +photo;
        sauver();
        return 'OK';
      },
    },
    album: {
      label: "Choisir l'album",
      run: async ({ lien }) => {
        if (!lienValide(lien)) throw new Error("Ce n'est pas un lien d'album partagé iCloud");
        etat.album = String(lien).trim(); etat.nom = ''; etat.photos = []; etat.erreur = '';
        sauver();
        await lancer();
        if (etat.erreur) throw new Error(etat.erreur);
        return { message: etat.photos.length + ' photos de « ' + etat.nom + ' »' };
      },
    },
  },
  async status() {
    return { album: !!etat.album, nom: etat.nom, photos: etat.photos, erreur: etat.erreur, apres: etat.apres, photo: etat.photo,
      texte: !etat.album ? 'Aucun album' : etat.erreur ? etat.erreur : etat.photos.length + ' photos · ' + etat.nom };
  },
});
