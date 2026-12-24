// Appareils : les appareils (iPhone, Mac…) qui se signalent au panneau.
// Un appareil envoie POST /api/appareils/action/signal avec { id, nom, type, batterie, enCharge }.
// Sur iPhone, c'est un Raccourci (appli Raccourcis) qui le fait tout seul.
const fs = require('fs');
const path = require('path');
const https = require('https');
const qs = require('querystring');
// Pas de « node:crypto » : le Node de la tablette (Termux) est trop vieux pour ce préfixe
const os = require('os');

// Identifiants iOS -> nom d'appli dans le panneau
const APPS = {
  'com.apple.MobileSMS': 'messages', 'com.apple.mobilephone': 'telephone', 'com.apple.mobilemail': 'mail',
  'com.facebook.Messenger': 'messenger', 'com.burbn.instagram': 'instagram', 'com.toyopagroup.picaboo': 'snapchat',
  'com.apple.mobilecal': 'calendrier', 'com.apple.facetime': 'facetime', 'net.whatsapp.WhatsApp': 'whatsapp',
  'com.zhiliaoapp.musically': 'tiktok', 'com.hammerandchisel.discord': 'discord', 'com.facebook.Facebook': 'facebook',
  'com.google.Gmail': 'gmail', 'com.google.ios.youtube': 'youtube',
};

// Vraies icônes des autres applis : demandées à l'App Store depuis la tablette, gardées en cache
const ICONES_FILE = path.join(__dirname, '..', '..', 'icones.json');
let icones = {};
try { icones = JSON.parse(fs.readFileSync(ICONES_FILE, 'utf8')); } catch (e) {}
const enCours = {};
function chercherIcone(appId) {
  if (!appId || /^com\.apple\.(MobileSMS|mobilephone|mobilecal|facetime)$/.test(appId) || icones[appId] !== undefined || enCours[appId]) return;   // Messages, Téléphone, Calendrier : pas sur l'App Store
  enCours[appId] = true;
  https.get({ host: 'itunes.apple.com', path: '/lookup?country=ca&bundleId=' + encodeURIComponent(appId), timeout: 8000 }, res => {
    let out = ''; res.on('data', c => (out += c));
    res.on('end', () => {
      delete enCours[appId];
      let r = null; try { r = JSON.parse(out).results[0]; } catch (e) { return; }
      // 256 px au lieu de 100 px : plus net
      icones[appId] = r ? { url: String(r.artworkUrl512 || r.artworkUrl100 || r.artworkUrl60 || '').replace(/\/\d+x\d+bb\./, '/256x256bb.'), nom: r.trackName } : null;
      try { fs.writeFileSync(ICONES_FILE, JSON.stringify(icones)); } catch (e) {}
    });
  }).on('error', () => { delete enCours[appId]; }).on('timeout', function () { this.destroy(); });
}

// Pochette de la chanson : l'iPhone ne l'envoie pas en Bluetooth. On la cherche sur internet
// (Deezer, sinon iTunes), puis on garde l'image sur la tablette : la prochaine fois, pas besoin d'internet.
const POCH_DIR = path.join(__dirname, '..', '..', 'public', 'pochettes');
const POCH_FILE = path.join(__dirname, '..', '..', 'pochettes.json');
let pochettes = {};   // « artiste|titre » → '/pochettes/xxx.jpg', ou { rien: date } si introuvable
try { pochettes = JSON.parse(fs.readFileSync(POCH_FILE, 'utf8')); } catch (e) {}
const pochEnCours = {}, vues = {};
function lireJson(host, chemin, cb) {
  https.get({ host, path: chemin, timeout: 8000 }, res => {
    let out = ''; res.on('data', c => (out += c));
    res.on('end', () => { let j = null; try { j = JSON.parse(out); } catch (e) {} cb(j); });
  }).on('error', () => cb(null)).on('timeout', function () { this.destroy(); });
}
function telecharger(url, fichier, cb, essais) {
  https.get(url, { timeout: 10000 }, res => {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && !(essais > 2)) {
      res.resume(); return telecharger(res.headers.location, fichier, cb, (essais || 0) + 1);
    }
    if (res.statusCode !== 200) { res.resume(); return cb(false); }
    const morceaux = []; res.on('data', c => morceaux.push(c));
    res.on('end', () => { try { fs.mkdirSync(POCH_DIR, { recursive: true }); fs.writeFileSync(fichier, Buffer.concat(morceaux)); cb(true); } catch (e) { cb(false); } });
  }).on('error', () => cb(false)).on('timeout', function () { this.destroy(); });
}
// On garde au plus 1000 pochettes (environ 50 Mo) : au-delà, on efface les plus vieilles
function menage() {
  try {
    const fichiers = fs.readdirSync(POCH_DIR).map(f => ({ f, t: fs.statSync(path.join(POCH_DIR, f)).mtimeMs }));
    if (fichiers.length <= 1000) return;
    fichiers.sort((a, b) => a.t - b.t).slice(0, fichiers.length - 1000).forEach(x => {
      fs.unlinkSync(path.join(POCH_DIR, x.f));
      Object.keys(pochettes).forEach(k => { if (pochettes[k] === '/pochettes/' + x.f) delete pochettes[k]; });
    });
    fs.writeFileSync(POCH_FILE, JSON.stringify(pochettes));
  } catch (e) {}
}
function chercherPochette(artiste, titre) {
  if (!titre) return '';
  const cle = 'dz|' + (artiste || '').toLowerCase() + '|' + titre.toLowerCase();   // « dz| » : recherche Deezer d'abord
  const v = pochettes[cle];
  if (typeof v === 'string') {
    // Rejouée : on la marque comme récente pour que le ménage la garde
    if (!vues[v]) { vues[v] = 1; try { const t = new Date(); fs.utimesSync(path.join(POCH_DIR, path.basename(v)), t, t); } catch (e) {} }
    return v;
  }
  if (v && Date.now() - v.rien < 24 * 3600 * 1000) return '';   // introuvable : on réessaie demain
  if (pochEnCours[cle]) return '';
  pochEnCours[cle] = true;
  const terme = encodeURIComponent((artiste ? artiste + ' ' : '') + titre);
  const fini = (url) => {
    const garder = (ok, chemin) => {
      delete pochEnCours[cle];
      pochettes[cle] = ok ? chemin : { rien: Date.now() };
      if (ok) menage();
      try { fs.writeFileSync(POCH_FILE, JSON.stringify(pochettes)); } catch (e) {}
    };
    if (!url) return garder(false);
    const nom = require('crypto').createHash('md5').update(cle).digest('hex').slice(0, 16) + '.jpg';
    telecharger(url, path.join(POCH_DIR, nom), ok => garder(ok, '/pochettes/' + nom));
  };
  // Deezer d'abord (c'est l'appli utilisée : mêmes pochettes), iTunes en plan B
  lireJson('api.deezer.com', '/search?limit=1&q=' + terme, k => {
    const d = k && k.data && k.data[0];
    if (d && d.album && (d.album.cover_big || d.album.cover_xl)) return fini(d.album.cover_big || d.album.cover_xl);   // 500 px : assez net, 3x plus léger
    lireJson('itunes.apple.com', '/search?country=ca&media=music&entity=song&limit=1&term=' + terme, j => {
      const r = j && j.results && j.results[0];
      fini(r && r.artworkUrl100 ? String(r.artworkUrl100).replace(/\/\d+x\d+bb\./, '/500x500bb.') : '');
    });
  });
  return '';
}

// Photos des contacts (écran d'appel, messages) : l'iPhone ne les envoie pas en Bluetooth.
// C'est le Mac qui les tire de son appli Contacts (mêmes contacts iCloud) ; on les garde sur la tablette.
const PHOTO_DIR = path.join(__dirname, '..', '..', 'public', 'contacts');
const PHOTO_FILE = path.join(__dirname, '..', '..', 'contacts.json');
let photos = {};   // nom du contact → '/contacts/xxx.jpg', ou { rien: date } si pas de photo
try { photos = JSON.parse(fs.readFileSync(PHOTO_FILE, 'utf8')); } catch (e) {}
const photosVoulues = {};   // nom → moment où on l'a demandée au Mac (0 = pas encore)
const APPS_CONTACTS = { messages: 1, telephone: 1, facetime: 1 };
function photoDe(nom) {
  nom = String(nom || '').trim();
  if (!nom || nom === 'Inconnu' || /^[+\d\s().-]+$/.test(nom)) return '';   // un numéro : pas de fiche
  const v = photos[nom];
  if (typeof v === 'string') return v;
  if (v && Date.now() - v.rien < 3 * 24 * 3600e3) return '';   // pas de photo : on redemande dans 3 jours
  if (photosVoulues[nom] === undefined) photosVoulues[nom] = 0;
  return '';
}
function garderPhoto(nom, jpg) {
  delete photosVoulues[nom];
  const b = jpg ? Buffer.from(String(jpg), 'base64') : null;
  if (!b || b.length < 100 || b.length > 3e6 || b[0] !== 0xff || b[1] !== 0xd8) { photos[nom] = { rien: Date.now() }; }
  else {
    const f = require('crypto').createHash('md5').update(nom).digest('hex').slice(0, 16) + '.jpg';
    try { fs.mkdirSync(PHOTO_DIR, { recursive: true }); fs.writeFileSync(path.join(PHOTO_DIR, f), b); photos[nom] = '/contacts/' + f + '?' + Date.now().toString(36); }
    catch (e) { photos[nom] = { rien: Date.now(), erreur: e.code };   // disque plein ou en lecture seule : pas de photo
    }
  }
  try { fs.writeFileSync(PHOTO_FILE, JSON.stringify(photos)); } catch (e) {}
}

// Paroles synchronisées : LRCLIB (gratuit, sans compte). On les garde sur la tablette.
const PAR_DIR = path.join(__dirname, '..', '..', 'paroles');
const PAR_BASE = process.env.PAROLES_URL || 'https://lrclib.net';   // PAROLES_URL : pour les tests seulement
const parMemoire = {}, parEnCours = {};
function lireUrl(url, cb) {
  const mod = url.startsWith('http:') ? require('http') : https;
  const req = mod.get(url, { timeout: 10000, headers: { 'User-Agent': 'Panneau/1.0' } }, res => {
    let out = ''; res.setEncoding('utf8'); res.on('data', c => (out += c));
    res.on('end', () => { let j = null; try { j = JSON.parse(out); } catch (e) {} cb(res.statusCode, j); });
  });
  req.on('error', () => cb(0, null)).on('timeout', function () { this.destroy(); });
}
// « [01:02.34]texte » → [[62.34, 'texte'], …]
function lireLrc(lrc) {
  const lignes = [];
  String(lrc || '').split(/\r?\n/).forEach(l => {
    const tags = []; let m; const re = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g;
    while ((m = re.exec(l))) tags.push(+m[1] * 60 + Number.parseFloat(m[2].replace(':', '.')));
    if (!tags.length) return;
    const texte = l.slice(l.lastIndexOf(']') + 1).trim();   // le texte suit la dernière balise de temps
    tags.forEach(t => lignes.push([Math.round(t * 100) / 100, texte]));
  });
  return lignes.sort((a, b) => a[0] - b[0]);
}
// « Titre (feat. X) - Remastered 2011 » → « Titre » (pour la recherche de secours)
function titreSimple(t) {
  return String(t || '').split(/ [-–] | \(| \[/)[0].trim() || String(t || '');
}
const aParoles = j => j && (j.syncedLyrics || j.plainLyrics || j.instrumental);
// La meilleure version : avec minutage d'abord, puis la durée la plus proche de la chanson qui joue
function meilleure(liste, duree) {
  const l = (Array.isArray(liste) ? liste : []).filter(aParoles);
  const ecart = x => (duree > 0 ? Math.abs((x.duration || duree) - duree) : 0);
  l.sort((x, y) => (!x.syncedLyrics - !y.syncedLyrics) || (ecart(x) - ecart(y)));
  return l[0] && ecart(l[0]) < 20 ? l[0] : null;
}
// Les essais, du plus précis au plus large, jusqu'à ce qu'un marche
function chercherParoles(artiste, titre, album, duree, cb) {
  const enc = encodeURIComponent, simple = titreSimple(titre);
  const base = 'artist_name=' + enc(artiste) + '&track_name=' + enc(titre);
  const essais = [
    '/api/get?' + base + (album ? '&album_name=' + enc(album) : '') + (duree > 0 ? '&duration=' + Math.round(duree) : ''),
    '/api/search?' + base,
    '/api/search?q=' + enc((artiste ? artiste + ' ' : '') + simple),
  ];
  if (simple !== titre) essais.splice(2, 0, '/api/search?artist_name=' + enc(artiste) + '&track_name=' + enc(simple));
  let joint = false;
  (function suivant(i) {
    if (i >= essais.length) return cb(null, !joint);
    lireUrl(PAR_BASE + essais[i], (code, j) => {
      if (code) joint = true;
      const r = Array.isArray(j) ? meilleure(j, duree) : (code === 200 && aParoles(j) ? j : null);
      if (r) return cb(r, false);
      suivant(i + 1);
    });
  })(0);
}
function paroles(artiste, titre, album, duree) {
  return new Promise(resolve => {
    if (!titre) return resolve({ trouve: false });
    const cle = require('crypto').createHash('md5').update((artiste || '').toLowerCase() + '|' + titre.toLowerCase()).digest('hex').slice(0, 16);
    const f = path.join(PAR_DIR, cle + '.json');
    let v = parMemoire[cle];
    if (!v) { try { v = JSON.parse(fs.readFileSync(f, 'utf8')); if (v.trouve) parMemoire[cle] = v; } catch (e) { v = null; /* pas encore cherchée */ } }
    // Trouvées : gardées pour toujours. Introuvables : on réessaie après 10 min (seulement en mémoire)
    if (v && (v.trouve || Date.now() - v.t < 10 * 60e3)) return resolve(v);
    if (parEnCours[cle]) return parEnCours[cle].push(resolve);
    parEnCours[cle] = [resolve];
    chercherParoles(artiste, titre, album, duree, (j, horsLigne) => {
      let r;
      if (j) {
        r = { trouve: true, synchro: lireLrc(j.syncedLyrics), texte: j.plainLyrics || '', instrumental: !!j.instrumental, t: Date.now() };
        try { fs.mkdirSync(PAR_DIR, { recursive: true }); fs.writeFileSync(f, JSON.stringify(r)); } catch (e) { console.error('[paroles] ' + e.message); }
      } else r = horsLigne ? { trouve: false, erreur: 'LRCLIB injoignable (Internet ?)' } : { trouve: false, t: Date.now() };
      if (!horsLigne) parMemoire[cle] = r;
      console.log('[paroles] ' + artiste + ' — ' + titre + ' : ' + (j ? (r.synchro.length ? 'synchronisées' : 'texte seulement') : r.erreur || 'introuvables'));
      const attente = parEnCours[cle]; delete parEnCours[cle];
      attente.forEach(cb => cb(r));
    });
  });
}

// Une notif effacée est reconnue par son numéro, son appli et son texte
function signature(uid, appId, titre, texte) { return [uid, appId || '', titre || '', texte || ''].join('|'); }

module.exports = (cfg) => {
  const FILE = path.join(__dirname, '..', '..', 'appareils.json');
  const EN_LIGNE_MS = (cfg.minutesEnLigne || 20) * 60 * 1000;
  let liste = {};
  try { liste = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) {}
  // Les noms que le pont a déjà en tête mais qui ont été fusionnés dans un autre appareil (ex. iphone-4456 → iphone16)
  const ALIAS_FILE = path.join(__dirname, '..', '..', 'alias.json');
  let ALIAS = {};
  try { ALIAS = JSON.parse(fs.readFileSync(ALIAS_FILE, 'utf8')); } catch (e) {}
  if (liste.iphone2 && liste.iphone16) { delete liste.iphone2; ALIAS.iphone2 = 'iphone16'; }
  const saveAlias = () => { try { fs.writeFileSync(ALIAS_FILE, JSON.stringify(ALIAS)); } catch (e) {} };
  saveAlias();
  // Un appareil créé par le pont faute de mieux (« iphone-xxxx », sans raccourci)
  // (le raccourci donne toujours un vrai nom, ex. « iPhone 16 » ; le pont, lui, crée juste « iPhone »)
  const parPont = k => !!liste[k] && !liste[k].raccourci && (liste[k].nom || 'iPhone') === 'iPhone';
  // Les appareils du panneau (avec raccourci) qui peuvent recevoir un iPhone Bluetooth inconnu :
  // pas déjà relié en ce moment, sans Bluetooth d'abord, puis le plus récemment vu
  function candidats(exclure) {
    return Object.keys(liste).filter(k => !parPont(k) && (liste[k].type || 'iphone') === 'iphone' && exclure.indexOf(k) < 0)
      .sort((a, b) => (!!liste[a].btAdresse - !!liste[b].btAdresse) || ((liste[b].vu || 0) - (liste[a].vu || 0)));
  }
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(liste, null, 2)); } catch (e) {} };

  const estMac = a => a && (a.type === 'mac' || a.type === 'macmini');   // MacBook, Mac mini…
  const MAC_VERSION = 24;   // à monter quand public/mac/installer.sh change : les Mac se mettent à jour tout seuls

  // ---- Pushover (faire sonner) ----
  const PO_FILE = path.join(__dirname, '..', '..', 'pushover.json');
  let po = {};
  try { po = JSON.parse(fs.readFileSync(PO_FILE, 'utf8')); } catch (e) {}
  function pushover(pathname, data) {
    return new Promise((resolve, reject) => {
      const body = qs.stringify(data);
      const req = https.request({ host: 'api.pushover.net', path: pathname, method: 'POST', timeout: 10000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, res => {
        let out = ''; res.on('data', c => (out += c));
        res.on('end', () => {
          let j = {}; try { j = JSON.parse(out); } catch (e) {}
          if (res.statusCode >= 400 || j.status !== 1) return reject(new Error('Pushover : ' + ((j.errors || []).join(', ') || res.statusCode)));
          resolve(j);
        });
      });
      req.on('timeout', () => req.destroy(new Error('Pushover ne répond pas')));
      req.on('error', reject);
      req.end(body);
    });
  }
  // Arrête TOUTES les sonneries du panneau encore actives (sur tous les iPhone)
  function toutArreter() {
    return pushover('/1/receipts/cancel_by_tag/panneau.json', { token: po.token }).catch(() => {});
  }
  async function sonner(qui, texte) {
    // Chaque iPhone = un appareil dans le même compte Pushover, nommé comme son id (ex. iphone, iphone2)
    qui = String(qui || 'iphone').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 25) || 'iphone';
    // Un Mac sonne lui-même : son petit programme demande au panneau aux 3 s s'il doit sonner
    if (liste[qui] && estMac(liste[qui])) {
      if (po.token) await toutArreter();
      po.receipt = 'mac'; po.depuis = Date.now(); po.qui = qui;
      fs.writeFileSync(PO_FILE, JSON.stringify(po));
      return;
    }
    if (!po.user || !po.token) throw new Error('Configure Pushover d\'abord');
    const msg = { token: po.token, user: po.user, title: texte ? 'Réveil' : 'Panneau', message: texte || '📍 Ton iPhone est ici!',
      priority: 2, retry: 30, expire: 600, sound: 'updown', device: qui, tags: 'panneau' };   // seulement ce cell, pas le Mac
    // Une sonnerie d'avant (même sur l'autre iPhone) continuerait aux 30 s : on l'arrête d'abord
    await toutArreter();
    const r = await pushover('/1/messages.json', msg);
    po.receipt = r.receipt; po.depuis = Date.now(); po.qui = qui;
    fs.writeFileSync(PO_FILE, JSON.stringify(po));
  }


  // L'as-tu arrêtée sur l'iPhone ? On demande à Pushover (au plus aux 5 s)
  let verifie = 0;
  function verifierSonnerie() {
    if (po.receipt === 'mac' && Date.now() - po.depuis > 120000) { delete po.receipt; fs.writeFileSync(PO_FILE, JSON.stringify(po)); }
    if (!po.receipt || po.receipt === 'mac' || Date.now() - verifie < 5000) return;
    verifie = Date.now();
    const recu = po.receipt;
    https.get({ host: 'api.pushover.net', path: `/1/receipts/${recu}.json?token=${encodeURIComponent(po.token)}`, timeout: 8000 }, res => {
      let out = ''; res.on('data', c => (out += c));
      res.on('end', () => {
        let j = {}; try { j = JSON.parse(out); } catch (e) {}
        if (po.receipt === recu && (j.acknowledged === 1 || j.expired === 1 || res.statusCode === 404)) {
          delete po.receipt; fs.writeFileSync(PO_FILE, JSON.stringify(po));
        }
      });
    }).on('error', () => {}).on('timeout', function () { this.destroy(); });
  }

  // ---- Pont Bluetooth (appli Android sur la tablette) ----
  // Notifs et appels arrivent de l'appli ; les commandes (accepter/refuser) attendent qu'elle les ramasse.
  let commandes = [];

  // ---- Répondre aux messages : le Bluetooth d'Apple (ANCS) ne permet pas d'écrire une réponse,
  // alors c'est le Mac (appli Messages, même compte iMessage) qui envoie le texte à ta place.

  // ---- Section Messages : le Mac lit chat.db (même compte iMessage que l'iPhone) et nous envoie ses dernières conversations ----
  const ms = { v: '', convos: [], raison: 'attente', mac: '', recu: 0 };
  // Contacts du Mac : [{ nom, a }] ; index numéro/courriel → nom. Gardés sur la tablette (sinon, après une mise à jour,
  // les noms redevenaient des numéros pendant une heure, et sans nom pas de photo).
  const CARNET_FILE = path.join(__dirname, '..', '..', 'carnet.json');
  let carnet = [], carnetIdx = {};
  function indexerCarnet() { carnetIdx = {}; carnet.forEach(x => { if (!carnetIdx[cleA(x.a)]) carnetIdx[cleA(x.a)] = x.nom; }); }
  const cleA = a => { a = String(a || '').trim().toLowerCase(); const d = a.replace(/[^0-9]/g, ''); return a.indexOf('@') > -1 ? a : d.slice(-10); };
  const nomDe = a => carnetIdx[cleA(a)] || joliNumero(a);
  try { carnet = JSON.parse(fs.readFileSync(CARNET_FILE, 'utf8')); indexerCarnet(); } catch (e) {}
  function joliNumero(a) {
    a = String(a || ''); const d = a.replace(/[^0-9]/g, '');
    if (a.indexOf('@') > -1 || d.length < 10) return a;
    const x = d.slice(-10);
    return (d.length > 10 ? '+' + d.slice(0, d.length - 10) + ' ' : '') + '(' + x.slice(0, 3) + ') ' + x.slice(3, 6) + '-' + x.slice(6);
  }
  // Les messages récents ont souvent leur texte seulement dans « attributedBody » (format typedstream d'Apple)
  function texteAB(hexa) {
    if (!hexa) return '';
    const b = Buffer.from(String(hexa), 'hex'), i = b.indexOf('NSString');
    if (i < 0) return '';
    let p = i + 8 + 5, n = b[p];
    if (n === 0x81) { n = b.readUInt16LE(p + 1); p += 3; }
    else if (n === 0x82) { n = b.readUInt32LE(p + 1); p += 5; }
    else p += 1;
    return b.slice(p, p + n).toString('utf8');
  }
  // Date d'Apple (depuis 2001, en nanosecondes sur les Mac récents) → millisecondes
  function dateApple(d) {
    d = +d || 0;
    if (d > 1e14) d = d / 1e9;
    return Math.round((d + 978307200) * 1000);
  }
  const PJ = m => /^image/.test(m) ? 'Photo' : /^video/.test(m) ? 'Vidéo' : /^audio/.test(m) ? 'Message vocal' : 'Pièce jointe';
  function batirConvos(p) {
    const parts = {};
    (p.parts || []).forEach(x => (parts[x.c] = parts[x.c] || []).push(x.h));
    const msgs = {};
    (p.msgs || []).forEach(x => (msgs[x.c] = msgs[x.c] || []).push(x));
    return (p.chats || []).map(c => {
      const membres = parts[c.id] || [], groupe = c.style === 43 || membres.length > 1;
      const l = (msgs[c.id] || []).sort((x, y) => x.d - y.d || x.id - y.id).map(m => {
        const texte = String(m.t || texteAB(m.ab) || '').replace(/￼/g, '').trim();
        const o = { id: m.id, moi: !!m.moi, t: dateApple(m.d), texte, sms: m.svc === 'SMS' };
        if (m.pj) o.pj = PJ(String(m.mime || ''));
        if (groupe && !m.moi) o.de = nomDe(m.de).split(' ')[0];
        if (m.moi) o.etat = m.err ? 'erreur' : m.dr > 0 ? 'lu' : m.di ? 'distribue' : 'envoye';
        return o;
      }).filter(m => m.texte || m.pj);
      const noms = membres.map(nomDe);
      const nom = c.nom || (groupe ? noms.map(x => x.split(' ')[0]).join(', ') : noms[0] || nomDe(c.ident));
      const dern = l[l.length - 1];
      return {
        id: c.guid, nom, groupe, membres: groupe ? noms : undefined, a: membres, sms: c.svc === 'SMS',
        photo: groupe ? '' : photoDe(nom), dernier: dern ? dern.t : dateApple(c.d),
        apercu: dern ? (dern.moi ? 'Toi : ' : groupe && dern.de ? dern.de + ' : ' : '') + (dern.texte || dern.pj) : '',
        nonLu: (msgs[c.id] || []).filter(m => !m.moi && !m.lu).length,
        msgs: l,
      };
    }).filter(c => c.msgs.length);
  }
  const envois = {}, journalEnvois = [];   // journal : combien de temps prend chaque envoi (pour trouver ce qui est lent)
  const macDispo = () => Object.keys(liste).filter(k => estMac(liste[k]) && Date.now() - (liste[k].vu || 0) < 20000 && (liste[k].v || 0) >= MAC_VERSION)
    .sort((x, y) => (liste[y].type === 'macmini') - (liste[x].type === 'macmini')).map(k => liste[k])[0];
  const hex = t => Buffer.from(String(t || ''), 'utf8').toString('hex');   // hex : jamais confondu avec MAJ, SONNE…
  function trouverNotif(qui, id) {
    const a = iphone(qui), n = a.notifs.find(x => x.id === String(id));
    if (!n) throw new Error('Ce message n\'est plus là');
    return { a, n };
  }
  // Le pont dit de quel iPhone il parle avec « qui » (l'id du panneau). Sans « qui » : ton iPhone.
  function iphone(qui) {
    qui = String(qui || 'iphone');
    if (ALIAS[qui]) qui = ALIAS[qui];
    const a = liste[qui] || (liste[qui] = { nom: 'iPhone', type: 'iphone' });
    a.notifs = a.notifs || [];
    return a;
  }

  // Adresse de la tablette sur le Wi-Fi (pour configurer le Raccourci de l'iPhone)
  function adresse() {
    try {
      const nets = require('os').networkInterfaces();
      const ips = [].concat.apply([], Object.keys(nets).map(k => nets[k]))
        .filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
      const ip = ips.find(a => /^192\.168\./.test(a)) || ips[0];
      return ip ? `http://${ip}:${process.env.PORT || 8080}` : '';
    } catch (e) { return ''; }
  }

  let pontVu = 0;
  let pontJournal = null;

  // Mises à jour de Pont iPhone : le panneau regarde la dernière version sur GitHub et garde l'APK
  // sur la tablette (public/pont/). L'appli la prend ensuite en local, sans passer par Chrome.
  const PONT_DIR = path.join(__dirname, '..', '..', 'public', 'pont');
  const PONT_APK = path.join(PONT_DIR, 'pont-iphone.apk');
  const PONT_INFO = path.join(PONT_DIR, 'version.json');
  const PONT_URL = 'https://github.com/alexylevesque/panneau-controle/releases/download/pont/';
  let pontDispo = null;   // { code, nom, pret }
  try { pontDispo = JSON.parse(fs.readFileSync(PONT_INFO, 'utf8')); } catch (e) {}
  let pontVerifie = 0, pontTelechargement = false;
  function prendre(url, cb, essais) {
    const req = https.get(url, { timeout: 20000, headers: { 'User-Agent': 'panneau' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && !(essais > 4)) {
        res.resume(); return prendre(res.headers.location, cb, (essais || 0) + 1);
      }
      if (res.statusCode !== 200) { res.resume(); return cb(null); }
      const morceaux = []; res.on('data', c => morceaux.push(c));
      res.on('end', () => cb(Buffer.concat(morceaux)));
      res.on('error', () => cb(null));
    });
    req.on('error', () => cb(null)).on('timeout', () => req.destroy());
  }
  function verifierPont(force) {
    if (pontTelechargement || (!force && Date.now() - pontVerifie < 30 * 60000)) return;
    pontVerifie = Date.now(); pontTelechargement = true;
    prendre(PONT_URL + 'pont-version.json?t=' + Date.now(), buf => {
      let v = null; try { v = JSON.parse(String(buf)); } catch (e) {}
      if (!v || !v.code) { pontTelechargement = false; return; }
      if (pontDispo && pontDispo.code === v.code && pontDispo.pret && fs.existsSync(PONT_APK)) { pontTelechargement = false; return; }
      prendre(PONT_URL + 'pont-iphone.apk', apk => {
        pontTelechargement = false;
        if (!apk || apk.length < 100000) return;
        try {
          fs.mkdirSync(PONT_DIR, { recursive: true });
          fs.writeFileSync(PONT_APK + '.tmp', apk); fs.renameSync(PONT_APK + '.tmp', PONT_APK);
          pontDispo = { code: v.code, nom: v.nom, pret: true, taille: apk.length };
          fs.writeFileSync(PONT_INFO, JSON.stringify(pontDispo));
        } catch (e) {}
      });
    });
  }
  verifierPont(true);
  setInterval(() => verifierPont(false), 5 * 60000);
  function vue() {
    const now = Date.now();
    return Object.keys(liste).map(id => {
      const a = liste[id];
      const o = Object.assign({}, a, { id, connecte: now - a.vu < EN_LIGNE_MS, ilYa: Math.round((now - a.vu) / 60000) });
      // Connecté pour vrai : le pont Bluetooth dit que l'iPhone est relié ET le pont répond encore
      if (o.notifs) o.notifs = o.notifs.map(n => {
        const ic = icones[n.appId];
        if (ic === undefined) chercherIcone(n.appId);
        n = ic ? Object.assign({}, n, { icone: ic.url, nomApp: ic.nom }) : Object.assign({}, n);
        if (APPS_CONTACTS[n.app]) n.photo = photoDe(n.titre);
        delete n.suggestions;
        return n;
      });
      if (o.appel) o.appel = Object.assign({}, o.appel, { photo: photoDe(o.appel.de) });
      o.bluetooth = estMac(a) ? now - (a.vu || 0) < 20000 : !!(a.bt && now - pontVu < 15000);
      if (estMac(a)) {   // état de l'interrupteur du Mac
        if (a.ferme && now - a.ferme < 30000 && (a.vu || 0) - a.ferme < 8000) o.bluetooth = false;   // vient de s'éteindre
        o.alim = (a.arret && now - a.arret < 60000) || (a.ferme && now - a.ferme < 30000 && o.bluetooth) ? 'arret' : o.bluetooth ? 'allume' : 'eteint';
        o.erreurArret = a.erreurArret && now - a.erreurArret.t < 120000 ? a.erreurArret.msg : '';
        delete o.arret; delete o.ferme;
      }
      delete o.masques;
      // Coupé depuis plus de 5 min : caché de la liste (on le garde en mémoire, il revient dès qu'il se reconnecte)
      o.cache = !o.bluetooth && now - (a.vu || 0) > 5 * 60 * 1000;
      if (o.musique) {
        o.musique = Object.assign({}, o.musique, { image: chercherPochette(o.musique.artiste, o.musique.titre) });
        o.musique.ecoule = (o.musique.ecoule || 0) + (o.musique.etat === 1 && o.musique.t ? (now - o.musique.t) / 1000 * (o.musique.vitesse || 1) : 0);
        if (o.musique.duree) o.musique.ecoule = Math.min(o.musique.ecoule, o.musique.duree);
        delete o.musique.t;
      }
      if (o.airpods) o.airpods = Object.assign({}, o.airpods, { actifs: now - o.airpods.vu < 2 * 60 * 1000 });
      return o;
    }).sort((a, b) => b.vu - a.vu).concat(serveurIci());
  }
  // Résumé de ce qui se voit à l'écran : s'il n'a pas bougé, rien à redessiner
  function signe() {
    const now = Date.now();
    const x = Object.keys(liste).map(id => {
      const a = liste[id], m = a.musique || {};
      return [id, !!(a.bt && now - pontVu < 15000), a.batterie, a.enCharge, a.appel && a.appel.uid, m.titre, m.artiste, m.etat, m.volume, m.duree, m.ecoule,
        (a.notifs || []).map(n => n.id + (n.nonLu ? '*' : '')).join()];
    });
    return require('crypto').createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
  }
  // L'ordi qui fait rouler le panneau (ex. la Z200) apparaît à la fin de la liste, avec ses stats en direct
  function serveurIci() { try { const a = require('../serveur/stats').appareil(); return a ? [a] : []; } catch (e) { return []; } }

  // ---- Écoute : on note chaque chanson écoutée au moins 30 s (pour le top de la semaine) ----
  // Gardé dans ecoute.json : { jours: { "2026-12-08": { "artiste|titre": [écoutes, secondes] } }, chansons: { "artiste|titre": { artiste, titre, album } } }
  const ECOUTE_FILE = path.join(__dirname, '..', '..', 'ecoute.json');
  let ecoute = { jours: {}, chansons: {} };
  try { const e = JSON.parse(fs.readFileSync(ECOUTE_FILE, 'utf8')); if (e && e.jours) ecoute = { jours: e.jours, chansons: e.chansons || {} }; } catch (e) {}
  const jourDe = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const enCoursEcoute = {};   // appareil → { cle, secondes, compte }
  let ecouteModif = false;
  function noterEcoute() {
    const now = Date.now();
    Object.keys(liste).forEach(id => {
      const a = liste[id], m = a.musique;
      const joue = m && m.titre && m.etat === 1 && a.bt && now - pontVu < 15000 && now - (m.vu || 0) < 15 * 60000;
      if (!joue) return;
      const cle = (m.artiste || '').trim() + '|' + String(m.titre).trim();
      let c = enCoursEcoute[id];
      if (!c || c.cle !== cle) c = enCoursEcoute[id] = { cle, secondes: 0, compte: false };
      c.secondes += 10;
      const jour = jourDe(new Date());
      const j = ecoute.jours[jour] = ecoute.jours[jour] || {};
      const v = j[cle] = j[cle] || [0, 0];
      v[1] += 10;
      if (!c.compte && c.secondes >= 30) { c.compte = true; v[0]++; }
      ecoute.chansons[cle] = { artiste: m.artiste || '', titre: m.titre, album: m.album || '' };
      ecouteModif = true;
    });
    if (!ecouteModif) return;
    ecouteModif = false;
    const garder = jourDe(new Date(now - 35 * 864e5));
    Object.keys(ecoute.jours).forEach(j => { if (j < garder) delete ecoute.jours[j]; });
    // On oublie les chansons qui ne sont plus dans aucun jour
    const vues = {};
    Object.keys(ecoute.jours).forEach(j => Object.keys(ecoute.jours[j]).forEach(k => { vues[k] = 1; }));
    Object.keys(ecoute.chansons).forEach(k => { if (!vues[k]) delete ecoute.chansons[k]; });
    try { fs.writeFileSync(ECOUTE_FILE, JSON.stringify(ecoute)); } catch (e) {}
  }
  setInterval(noterEcoute, 10000).unref();
  // Additionne les jours [debut, debut + 7[ (debut = 0 : les 7 derniers jours, aujourd'hui compris)
  function semaine(decalage) {
    const tot = {};
    for (let i = decalage; i < decalage + 7; i++) {
      const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i);
      const j = ecoute.jours[jourDe(d)] || {};
      Object.keys(j).forEach(k => { const t = tot[k] = tot[k] || [0, 0]; t[0] += j[k][0]; t[1] += j[k][1]; });
    }
    return tot;
  }
  const classer = tot => Object.keys(tot).filter(k => tot[k][0] > 0).sort((a, b) => (tot[b][0] - tot[a][0]) || (tot[b][1] - tot[a][1]));
  function top() {
    const cette = semaine(0), avant = semaine(7);
    const rangAvant = {};
    classer(avant).forEach((k, i) => { rangAvant[k] = i + 1; });
    const chansons = classer(cette).slice(0, 10).map((k, i) => {
      const c = ecoute.chansons[k] || { artiste: k.split('|')[0], titre: k.split('|').slice(1).join('|') };
      return { rang: i + 1, artiste: c.artiste, titre: c.titre, album: c.album || '', ecoutes: cette[k][0], minutes: Math.round(cette[k][1] / 60),
               avant: rangAvant[k] || 0, image: chercherPochette(c.artiste, c.titre) };
    });
    const art = {};
    Object.keys(cette).forEach(k => {
      const n = (ecoute.chansons[k] || {}).artiste || k.split('|')[0];
      if (!n) return;
      const x = art[n] = art[n] || { nom: n, ecoutes: 0, secondes: 0, cle: k };
      x.ecoutes += cette[k][0]; x.secondes += cette[k][1];
    });
    const artistes = Object.values(art).filter(x => x.ecoutes).sort((a, b) => (b.ecoutes - a.ecoutes) || (b.secondes - a.secondes)).slice(0, 5)
      .map(x => { const c = ecoute.chansons[x.cle] || {}; return { nom: x.nom, ecoutes: x.ecoutes, image: chercherPochette(c.artiste, c.titre) }; });
    // Minutes par jour (pour la petite barre de la semaine)
    const jours = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i);
      const j = ecoute.jours[jourDe(d)] || {};
      jours.push({ nom: d.toLocaleDateString('fr-CA', { weekday: 'short' }).replace('.', ''), minutes: Math.round(Object.values(j).reduce((s, v) => s + v[1], 0) / 60) });
    }
    const sec = o => Object.values(o).reduce((s, v) => s + v[1], 0);
    return { chansons, artistes, jours, minutes: Math.round(sec(cette) / 60), minutesAvant: Math.round(sec(avant) / 60),
             nbChansons: Object.keys(cette).filter(k => cette[k][0] > 0).length };
  }
  // ---- Karaoké sur la télé : l'appli Pont Télé (Fire TV) demande ici la chanson et ses paroles ----
  // Couleurs des pochettes, calculées par la tablette (copie 4x4 en PNG + couleur moyenne) pour le fond du karaoké
  const couleurs = {};
  function garderCouleurs(image, png, couleur) {
    image = String(image || ''); png = String(png || ''); couleur = String(couleur || '');
    if (!/^\/pochettes\/\w+\.jpg$/.test(image) || !/^data:image\/png;base64,[A-Za-z0-9+\/=]{20,2000}$/.test(png) || !/^#[0-9a-f]{6}$/i.test(couleur)) return 'ignoré';
    couleurs[image] = { png, couleur };
    const cles = Object.keys(couleurs);
    if (cles.length > 60) delete couleurs[cles[0]];
    return 'OK';
  }
  async function karaoke(cleConnue) {
    global.panneauKaraokeVu = Date.now();   // Pont Télé est ouverte : la Fire TV ne doit pas se mettre en veille (plugin firetv)
    const now = Date.now();
    const ids = Object.keys(liste).filter(id => { const a = liste[id]; return a.musique && a.musique.titre && a.bt && now - pontVu < 15000; })
      .sort((x, y) => ((liste[y].musique.etat === 1) - (liste[x].musique.etat === 1)) || ((liste[y].musique.vu || 0) - (liste[x].musique.vu || 0)));
    if (!ids.length) return { joue: false };
    const m = liste[ids[0]].musique;
    let ecoule = (m.ecoule || 0) + (m.etat === 1 && m.t ? (now - m.t) / 1000 * (m.vitesse || 1) : 0);
    if (m.duree) ecoule = Math.min(ecoule, m.duree);
    const cle = (m.artiste || '') + '|' + m.titre + '|' + Math.round(m.duree || 0);
    const r = { joue: m.etat === 1, titre: m.titre, artiste: m.artiste || '', album: m.album || '', duree: m.duree || 0, ecoule, vitesse: m.vitesse || 1,
                image: chercherPochette(m.artiste, m.titre), cle };
    const c = couleurs[r.image];
    if (c) { r.fond = c.png; r.couleur = c.couleur; }
    // Les paroles seulement quand la chanson change (l'appli les garde)
    if (cleConnue !== cle) {
      const p = await paroles(String(m.artiste || ''), String(m.titre), String(m.album || ''), +m.duree || 0);
      r.paroles = p && p.trouve ? { synchro: p.synchro || [], texte: p.synchro && p.synchro.length ? '' : p.texte || '', instrumental: !!p.instrumental } : { synchro: [], texte: '' };
    }
    return r;
  }

  return {
    name: 'Appareils',
    icon: '📱',
    actions: {
      signal: { label: 'Signaler', run: async (p) => {
        const id = String(p.id || p.nom || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40);
        if (!id) throw new Error('id manquant');
        const a = liste[id] || {};
        a.nom = String(p.nom || a.nom || id).slice(0, 40);
        a.type = String(p.type || a.type || 'iphone').toLowerCase();
        if (p.batterie !== undefined && p.batterie !== '') {
          let b = Number.parseFloat(String(p.batterie).replace(',', '.'));
          if (b > 0 && b <= 1) b = b * 100;            // Raccourcis peut donner 0.85
          if (!Number.isNaN(b)) a.batterie = Math.round(b);
        }
        if (p.enCharge !== undefined) a.enCharge = p.enCharge === true || /^(1|true|oui|yes|vrai)$/i.test(String(p.enCharge));
        a.vu = Date.now();
        a.raccourci = true;
        liste[id] = a;
        save();
        return 'OK';
      } },
      // Le Mac (petit programme installé avec mac/installer.sh) : pile aux 3 s, et « dois-je sonner ? »
      mac: { label: 'Mac', run: async (p) => {
        const id = String(p.id || 'mac').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40) || 'mac';
        const a = liste[id] || (liste[id] = { type: 'mac' });
        const typeMac = p.type === 'macmini' ? 'macmini' : 'mac';
        const avant = JSON.stringify([a.nom, a.batterie, a.enCharge]);
        a.type = typeMac; a.raccourci = true;
        if (p.nom) a.nom = String(p.nom).slice(0, 40);
        if (!a.nom) a.nom = 'Mac';
        const b = Number.parseInt(p.batterie, 10);
        if (!Number.isNaN(b)) a.batterie = b; else delete a.batterie;
        a.enCharge = !!p.enCharge;
        a.vu = Date.now();
        const n = k => (Number.isFinite(+p[k]) ? Math.round(+p[k]) : undefined);
        a.stats = { cpu: n('cpu'), ram: n('ram'), disque: n('disque'), libreGo: n('libreGo'), allume: n('allume'), memGo: n('memGo'),
                    ventilos: n('ventilos'), ventilo: n('ventilo'), ventiloMax: n('ventiloMax'), temp: n('temp') };
        if (p.erreurArret) a.erreurArret = { t: Date.now(), msg: String(p.erreurArret).slice(0, 150) };
        if (JSON.stringify([a.nom, a.batterie, a.enCharge]) !== avant) save();
        a.v = +p.v || 1;
        if ((+p.v || 1) < MAC_VERSION) return 'MAJ';
        if (a.arret && Date.now() - a.arret < 60000) { delete a.arret; a.ferme = Date.now(); return 'ETEINS'; }
        verifierSonnerie();
        let r = po.receipt === 'mac' && po.qui === id ? 'SONNE' : 'OK';
        // Messages à envoyer et photos de contacts à chercher (en hexadécimal, une commande par mot)
        // Redonné à chaque passage tant que le Mac n'a pas dit « fini » (une réponse perdue en route ne perd plus le message) :
        // le Mac se souvient de ceux qu'il a déjà pris et ne les envoie jamais deux fois.
        Object.keys(envois).forEach(k => {
          const e = envois[k];
          if (e.etat !== 'attente' && e.etat !== 'envoi') return;
          if (e.etat === 'attente') { e.etat = 'envoi'; e.pris = Date.now(); e.parMac = id; }
          if (e.parMac !== id) return;   // avec deux Mac allumés, un seul l'envoie
          if (e.fil) r += ' ECRIS:' + k + ':' + hex(e.fil.guid) + ':' + hex(e.fil.h) + ':' + hex(e.fil.svc) + ':' + hex(e.fil.secours) + ':' + hex(e.texte);
          else r += ' ENVOIE:' + k + ':' + hex(e.a) + ':' + hex(e.texte);
        });
        Object.keys(photosVoulues).filter(nom => Date.now() - photosVoulues[nom] > 120000).slice(0, 3).forEach(nom => {
          photosVoulues[nom] = Date.now();
          r += ' PHOTO:' + Buffer.from(nom, 'utf8').toString('hex');
        });
        // Le panneau n'a pas encore les conversations : on les demande
        if (!ms.recu || Date.now() - ms.recu > 10 * 60000) r += ' MSGS';
        if (!carnet.length && Date.now() - (ms.carnetDemande || 0) > 120000) { ms.carnetDemande = Date.now(); r += ' MSGS CONTACTS'; }
        return r;
      } },
      // Faire sonner
      pushover: { label: 'Configurer Pushover', run: async ({ user, token }) => {
        po = { user: String(user || '').trim(), token: String(token || '').trim() };
        await sonner();                     // test : ça sonne tout de suite
        return 'Configuré';
      } },
      sonner: { label: 'Faire sonner', run: async ({ id }) => { await sonner(id); return 'Ça sonne'; } },
      arreter: { label: 'Arrêter la sonnerie', run: async () => {
        if (po.receipt && po.receipt !== 'mac') await pushover(`/1/receipts/${po.receipt}/cancel.json`, { token: po.token }).catch(() => {});
        if (po.token) await toutArreter();
        delete po.receipt; fs.writeFileSync(PO_FILE, JSON.stringify(po));
        return 'Arrêté';
      } },

      // Reçu du pont Bluetooth : { evt: 'ajout'|'modif'|'retrait', uid, appId, titre, sousTitre, texte, date, categorie, batterie? }
      ancs: { label: 'Notification iPhone', run: async (p) => {
        const a = iphone(p.qui);
        a.vu = Date.now();
        // Si on reçoit quelque chose de cet iPhone, c'est qu'il est relié
        a.bt = p.connecte !== undefined ? !!p.connecte : true;
        if (p.batterie !== undefined) {
          const b = Math.round(+p.batterie);
          // La pile monte = en charge, elle baisse = débranché
          if (a.batterie !== undefined && b !== a.batterie) a.enCharge = b > a.batterie;
          a.batterie = b;
        }
        const uid = String(p.uid);
        if (p.evt === 'retrait') {
          a.notifs = a.notifs.filter(n => n.id !== uid);
          if (a.appel && a.appel.uid === uid) a.appel = null;
        } else if (p.evt && (a.masques || []).indexOf(signature(uid, p.appId, p.titre, p.texte || p.sousTitre)) >= 0) {
          // notif effacée sur le panneau : l'iPhone la renvoie parfois (à la reconnexion), on l'ignore
        } else if (p.evt) {
          const appel = p.categorie === 'appel' || p.categorie === 1;
          if (appel) a.appel = { uid, de: p.titre || 'Inconnu', numero: p.sousTitre || '' };
          else {
            const n = { id: uid, app: APPS[p.appId] || 'autre', appId: p.appId, titre: p.titre || '', texte: p.texte || p.sousTitre || '',
                        heure: p.heure || new Date().toTimeString().slice(0, 5), nonLu: true };
            a.notifs = [n].concat(a.notifs.filter(x => x.id !== uid)).slice(0, 40);
          }
        }
        save();
        return 'OK';
      } },
      // Le pont présente un iPhone Bluetooth : à quel appareil du panneau il correspond ?
      // Ton premier iPhone = « iphone ». Un nouveau = le dernier iPhone vu par son raccourci qui n'a pas encore de Bluetooth.
      lier: { label: 'Lier un iPhone', run: async ({ adresse, ancien }) => {
        adresse = String(adresse || '').toUpperCase();
        if (!adresse) throw new Error('adresse manquante');
        for (const id of Object.keys(liste)) if (liste[id].btAdresse === adresse) return id;
        // Adresse inconnue (l'iPhone peut changer d'adresse Bluetooth) : on la donne à un appareil
        // du panneau qui n'est pas relié en ce moment. Les iPhone reliés sont dans « bt ».
        const relies = Object.keys(liste).filter(k => liste[k].bt && Date.now() - pontVu < 15000);
        let id = ancien && !relies.includes('iphone') && liste.iphone && !liste.iphone.btAdresse ? 'iphone' : candidats(relies)[0];
        if (!id) id = 'iphone-' + adresse.replace(/:/g, '').slice(-4).toLowerCase();
        iphone(id).btAdresse = adresse; save();
        return id;
      } },
      // Journal de l'appli Pont iPhone (envoyé aux 10 s) : pour voir à distance pourquoi l'iPhone ne se relie pas
      pontJournal: { label: 'Journal Pont iPhone', run: async (p) => { pontJournal = Object.assign({}, p, { recu: new Date().toISOString() }); return 'OK'; } },
      // L'appli Pont iPhone demande s'il y a une nouvelle version (et force une vérif si on le veut)
      pontMaj: { label: 'Mise à jour Pont iPhone', run: async (p) => {
        if (p && p.verifier) verifierPont(true);
        return Object.assign({ verification: pontTelechargement }, pontDispo || { code: 0 });
      } },
      pontDiag: { label: 'Diagnostic Pont iPhone', run: async () => pontJournal || { rien: 'Pas encore de journal (Pont iPhone 2.7 ou plus requis)' } },
      // Le pont vient chercher les commandes en attente
      // « prets » = les iPhone vraiment reliés en ce moment (envoyé chaque seconde par le pont 2.1+)
      commandes: { label: 'Commandes', run: async ({ prets } = {}) => {
        pontVu = Date.now();
        if (Array.isArray(prets)) prets = prets.map(q => ALIAS[q] || String(q));
        // Un iPhone relié sous un nom « iphone-xxxx » : on le fusionne dans le bon appareil (celui pas relié)
        if (Array.isArray(prets)) prets = prets.map(q => {
          if (!parPont(q) || !liste[q]) return q;
          const t = candidats(prets)[0];
          if (!t) return q;
          const x = liste[q], a = liste[t];
          a.btAdresse = x.btAdresse; a.bt = true;
          if (x.batterie !== undefined) a.batterie = x.batterie;
          if (x.enCharge !== undefined) a.enCharge = x.enCharge;
          a.notifs = (x.notifs || []).concat(a.notifs || []).slice(0, 40);
          if (x.appel) a.appel = x.appel;
          delete liste[q]; ALIAS[q] = t; saveAlias(); save();
          return t;
        });
        if (Array.isArray(prets)) Object.keys(liste).forEach(k => {
          const on = prets.indexOf(k) >= 0;
          if (on) liste[k].vu = Date.now();
          // (aussi un appareil sans adresse resté « relié » : il montrait une vieille chanson sur l'accueil)
          if (liste[k].bt !== on && (on || liste[k].btAdresse || liste[k].bt)) { liste[k].bt = on; save(); }
        });
        const c = commandes; commandes = []; return c;
      } },
      // Depuis l'écran : accepter / refuser l'appel
      appel: { label: 'Répondre à l\'appel', run: async ({ accepter, id }) => {
        const a = iphone(id);
        if (!a.appel) throw new Error('Pas d\'appel en cours');
        let q = String(id || 'iphone');
        const vieux = Object.keys(ALIAS).filter(k => ALIAS[k] === q);   // le pont connaît peut-être encore l'ancien nom
        vieux.concat([q]).forEach(qq => commandes.push({ qui: qq, uid: a.appel.uid, action: accepter ? 'positive' : 'negative' }));
        a.appel = null; save();
        return accepter ? 'Accepté' : 'Refusé';
      } },
      // Pile des AirPods captée par la tablette
      airpods: { label: 'AirPods', run: async (p) => {
        const a = iphone();
        a.airpods = { nom: p.nom || 'AirPods', gauche: p.gauche, droite: p.droite, etui: p.etui,
                      chargeGauche: !!p.chargeGauche, chargeDroite: !!p.chargeDroite, chargeEtui: !!p.chargeEtui, vu: Date.now() };
        save();
        return 'OK';
      } },
      // Effacer une notif du panneau (id) ou toutes (tout: true). Elle reste sur l'iPhone.
      effacer: { label: 'Effacer une notification', run: async ({ id, qui, tout }) => {
        const a = iphone(qui);
        const ids = tout ? a.notifs.map(n => n.id) : [String(id)];
        // On retient la notif au complet (numéro + appli + texte), pas juste son numéro : l'iPhone
        // renumérote ses notifs à chaque reconnexion, et une nouvelle notif reprenait le numéro d'une
        // notif effacée… et restait cachée pour toujours.
        const sigs = a.notifs.filter(n => ids.indexOf(n.id) >= 0).map(n => signature(n.id, n.appId, n.titre, n.texte));
        a.masques = (a.masques || []).filter(m => m.indexOf('|') > 0).concat(sigs).slice(-300);
        a.notifs = a.notifs.filter(n => ids.indexOf(n.id) < 0);
        save(); return 'OK';
      } },
      // Musique qui joue sur l'iPhone (reçue du pont, service média d'Apple)
      musique: { label: 'Musique iPhone', run: async (p) => {
        const a = iphone(p.qui);
        const m = a.musique || {};
        ['joueur', 'etat', 'vitesse', 'ecoule', 'volume', 'artiste', 'album', 'titre', 'duree', 'repete', 'aleatoire'].forEach(k => {
          if (p[k] !== undefined) m[k] = p[k];
        });
        if (p.ecoule !== undefined || p.etat !== undefined) m.t = Date.now();   // moment où « ecoule » était vrai
        m.vu = Date.now();
        a.musique = m;
        return 'OK';
      } },
      // Depuis l'écran : lecture, pause, suivant… (le pont l'envoie à l'iPhone)
      media: { label: 'Commande musique', run: async ({ id, cmd, n }) => {
        const CODES = { lecture: 0, pause: 1, basculer: 2, suivant: 3, precedent: 4, volPlus: 5, volMoins: 6, avance: 9, recule: 10 };
        if (CODES[cmd] === undefined) throw new Error('Commande inconnue');
        const q = String(id || 'iphone');
        const a = iphone(q);
        if (a.musique && (cmd === 'basculer' || cmd === 'lecture' || cmd === 'pause')) {   // réaction immédiate à l'écran
          const m = a.musique, joue = cmd === 'lecture' || (cmd === 'basculer' && m.etat !== 1);
          if (m.etat === 1 && m.t) m.ecoule = (m.ecoule || 0) + (Date.now() - m.t) / 1000 * (m.vitesse || 1);
          m.etat = joue ? 1 : 0; m.t = Date.now();
        }
        const vieux = Object.keys(ALIAS).filter(k => ALIAS[k] === q);
        // n = combien de fois (le slider du volume envoie plusieurs crans d'un coup ; l'iPhone a 16 crans)
        const fois = Math.max(1, Math.min(16, Math.round(+n || 1)));
        if (a.musique && (cmd === 'volPlus' || cmd === 'volMoins'))
          a.musique.volume = Math.max(0, Math.min(1, (a.musique.volume || 0) + (cmd === 'volPlus' ? fois : -fois) / 16));
        for (let i = 0; i < fois; i++) vieux.concat([q]).forEach(qq => commandes.push({ qui: qq, musique: CODES[cmd] }));
        return 'OK';
      } },
      // ---- Répondre à un message ----
      // Gemini propose 3 réponses courtes (gardées avec le message : on ne redemande pas)
      suggestions: { label: 'Réponses proposées', run: async ({ qui, id, encore }) => {
        const { a, n } = trouverNotif(qui, id);
        if (n.suggestions && !encore) return n.suggestions;
        if (!global.panneauGemini || !global.panneauGeminiPret()) throw new Error('Ajoute ta clé Gemini dans la section IA pour avoir des réponses proposées');
        const fil = a.notifs.filter(x => x.app === n.app && x.titre === n.titre).slice(0, 6).reverse().map(x => '- ' + x.texte).join('\n');
        const consigne = 'Tu aides l\'utilisateur à répondre à ses textos. Il vit au Québec et texte en français québécois familier : court, naturel, ' +
          'comme un vrai texto entre proches (tutoiement, pas de formule polie, pas de signature, un emoji au plus). ' +
          'Propose exactement 3 réponses différentes : une qui dit oui ou va dans le sens du message, une qui dit non ou plus tard, une qui pose une question ou propose autre chose. ' +
          'Au plus 15 mots chacune. Réponds UNIQUEMENT avec un tableau JSON de 3 chaînes, rien d\'autre.';
        const deja = encore && n.suggestions ? '\n\nPropose des idées différentes de celles-ci : ' + JSON.stringify(n.suggestions) : '';
        const texte = await global.panneauGemini('Message de ' + (n.titre || 'quelqu\'un') + (fil ? ' (du plus vieux au plus récent) :\n' + fil : ' : ' + n.texte) + deja, consigne);
        let l = null;
        try { l = JSON.parse(texte.slice(texte.indexOf('['), texte.lastIndexOf(']') + 1)); } catch (e) {}
        const sansGuillemetsFin = s => { let i = s.length; while (i > 0 && (s[i - 1] === '"' || s[i - 1] === '»')) i--; return s.slice(0, i); };
        if (!Array.isArray(l)) l = texte.split('\n').map(x => sansGuillemetsFin(x.trim().replace(/^[-*\d.)"«]+/, '')).trim());
        l = l.map(x => String(x || '').trim().slice(0, 200)).filter(Boolean).slice(0, 3);
        if (!l.length) throw new Error('Gemini n\'a rien proposé, réessaie');
        n.suggestions = l; save();
        return l;
      } },
      repondre: { label: 'Répondre à un message', run: async ({ qui, id, texte }) => {
        const { n } = trouverNotif(qui, id);
        texte = String(texte || '').trim().slice(0, 2000);
        if (!texte) throw new Error('Écris ta réponse d\'abord');
        if (n.app !== 'messages') throw new Error('Seulement pour l\'appli Messages : Apple ne laisse pas répondre aux autres applis');
        const mac = macDispo();
        if (!mac) throw new Error(Object.keys(liste).some(k => estMac(liste[k]) && Date.now() - (liste[k].vu || 0) < 20000)
          ? 'Le Mac se met à jour, réessaie dans quelques secondes' : 'Allume un Mac : c\'est lui qui envoie le message à ta place');
        const k = Date.now().toString(36) + require('crypto').randomBytes(3).toString('hex');
        envois[k] = { etat: 'attente', t: Date.now(), qui: String(qui || 'iphone'), id: n.id, a: n.titre, texte, mac: mac.nom };
        return { n: k, mac: mac.nom };
      } },
      // ---- Section Messages ----
      // Le Mac envoie ses dernières conversations (quand elles changent), ou dit pourquoi il ne peut pas
      messagesMac: { label: 'Conversations (Mac)', run: async (p) => {
        const nomMac = liste[p.id] ? liste[p.id].nom : 'le Mac';
        ms.recu = Date.now();
        if (Array.isArray(p.contacts) && p.contacts.length) {
          const vus = {};
          carnet = [].concat.apply([], p.contacts.map(l => (Array.isArray(l) ? l : [l]))).map(x => ({ nom: [x.f, x.l].filter(Boolean).join(' ') || x.n || x.o || '', a: String(x.a || '').trim() }))
            .filter(x => x.nom && x.a && !vus[x.nom + x.a] && (vus[x.nom + x.a] = 1));
          carnet.sort((x, y) => x.nom.localeCompare(y.nom, 'fr'));
          indexerCarnet();
          try { fs.writeFileSync(CARNET_FILE, JSON.stringify(carnet)); } catch (e) {}
        }
        // Deux Mac : celui qui a l'accès gagne. Un Mac sans accès ne cache pas les conversations envoyées par l'autre.
        if (p.raison) {
          if (!ms.raison && ms.parMac && ms.parMac !== p.id && Date.now() - ms.bon < 30 * 60000) return 'OK';
          ms.raison = String(p.raison).slice(0, 20); ms.convos = []; ms.mac = nomMac;
        } else { ms.raison = ''; ms.convos = batirConvos(p); ms.parMac = p.id; ms.bon = Date.now(); ms.mac = nomMac; }
        ms.v = Date.now().toString(36);
        return 'OK';
      } },
      // Le panneau demande les conversations (rien si elles n'ont pas change)
      messages: { label: 'Conversations', run: async ({ v }) => {
        const macVu = Object.keys(liste).some(k => estMac(liste[k]) && Date.now() - (liste[k].vu || 0) < 20000);
        if (!ms.recu || (!macVu && ms.raison)) return { v: 'mac' + macVu, raison: macVu ? 'attente' : 'mac', convos: [] };
        // Les photos de contacts arrivent après : on les remet à jour
        let change = false;
        ms.convos.forEach(c => { if (!c.groupe) { const ph = photoDe(c.nom); if (ph !== c.photo) { c.photo = ph; change = true; } } });
        if (change) ms.v = Date.now().toString(36);
        if (v === ms.v) return { meme: true };
        return { v: ms.v, raison: ms.raison, mac: ms.mac, convos: ms.convos };
      } },
      // Vignettes du carnet de contacts du Mac (pour les avatars de Messages et l'écran d'appel)
      photosCarnet: { label: 'Photos des contacts (Mac)', run: async ({ photos: liste2 }) => {
        let n = 0;
        [].concat.apply([], (liste2 || []).map(l => (Array.isArray(l) ? l : [l]))).forEach(x => {
          const nom = [x.f, x.l].filter(Boolean).join(' ') || x.n || x.o || '';
          if (!nom || typeof photos[nom] === 'string' || !x.img) return;
          const b = Buffer.from(String(x.img), 'hex'), i = b.indexOf(Buffer.from([0xff, 0xd8]));
          if (i < 0) return;
          garderPhoto(nom, b.slice(i).toString('base64')); n++;
          [x.n, x.o].forEach(autre => { if (autre && autre !== nom && typeof photos[autre] !== 'string') garderPhoto(autre, b.slice(i).toString('base64')); });
        });
        return n;
      } },
      contactsMac: { label: 'Contacts (Mac)', run: async () => carnet },
      // Écrire dans une conversation (chat = son id) ou à quelqu'un de nouveau (a = numéro ou courriel)
      ecrire: { label: 'Écrire un message', run: async ({ chat, a, nom, texte }) => {
        texte = String(texte || '').trim().slice(0, 2000);
        if (!texte) throw new Error('Écris ton message d\'abord');
        const c = chat ? ms.convos.find(x => x.id === chat) : null;
        if (chat && !c) throw new Error('Conversation introuvable');
        const mac = macDispo();
        if (!mac) throw new Error(Object.keys(liste).some(k => estMac(liste[k]) && Date.now() - (liste[k].vu || 0) < 20000)
          ? 'Le Mac se met à jour, réessaie dans quelques secondes' : 'Allume un Mac : c\'est lui qui envoie le message à ta place');
        const k = Date.now().toString(36) + require('crypto').randomBytes(3).toString('hex');
        envois[k] = { etat: 'attente', t: Date.now(), qui: 'iphone', texte, mac: mac.nom, a: c ? c.nom : String(nom || a || ''),
                      fil: c ? { guid: c.groupe ? c.id : '', h: c.groupe ? '' : c.a[0] || '', svc: c.sms ? 'SMS' : '', secours: c.id }
                             : { guid: '', h: String(a || '').trim(), svc: '', secours: '' } };
        if (!envois[k].fil.guid && !envois[k].fil.h) throw new Error('À qui ? Choisis un contact');
        return { n: k, mac: mac.nom };
      } },
      envoi: { label: 'Où en est l\'envoi', run: async ({ n }) => {
        const e = envois[n]; if (!e) throw new Error('Envoi inconnu');
        if (e.etat === 'attente' && Date.now() - e.t > 20000) { e.etat = 'erreur'; e.msg = 'Le Mac n\'a pas pris le message (il est peut-être en veille)'; }
        if (e.etat === 'envoi' && Date.now() - e.pris > 60000) { e.etat = 'erreur'; e.msg = 'Le Mac ne répond pas. Regarde son écran : il demande peut-être une permission'; }
        return { etat: e.etat, msg: e.msg || '', cible: e.cible || '', mac: e.mac, duree: e.duree };
      } },
      // Le Mac dit si l'envoi a marché
      envoiFait: { label: 'Envoi fait (Mac)', run: async ({ n, ok, msg, cible, secondes }) => {
        const e = envois[n]; if (!e) return 'inconnu';
        e.duree = Math.round((Date.now() - e.t) / 1000);
        journalEnvois.unshift({ quand: new Date().toISOString(), ok: !!ok, total: e.duree, attente: Math.round(((e.pris || e.t) - e.t) / 1000),
                                messages: +secondes || 0, msg: String(msg || cible || '').slice(0, 120) });
        journalEnvois.length = Math.min(journalEnvois.length, 20);
        e.etat = ok ? 'envoye' : 'erreur'; e.msg = String(msg || '').slice(0, 200); e.cible = String(cible || '').slice(0, 80);
        // -1743 : macOS n'a pas encore donné la permission au programme du Mac de contrôler Messages / Contacts
        if (!ok && /-1743|-10004|not authori|pas autoris|n.est pas autoris/i.test(e.msg))
          e.msg = 'Le Mac n\'a pas la permission. Sur le Mac : Réglages Système > Confidentialité et sécurité > Automatisation > « bash » : active Messages et Contacts';
        else if (!ok && /-1728|Can.t get participant|participant/i.test(e.msg))
          e.msg = 'Messages ne trouve pas ce contact. Vérifie que ' + e.mac + ' est connecté à iMessage avec ton compte Apple';
        if (ok) {
          const a = iphone(e.qui), x = a.notifs.find(y => y.id === e.id);
          if (x) { x.reponse = e.texte; x.nonLu = false; save(); }
        }
        Object.keys(envois).forEach(c => { if (Date.now() - envois[c].t > 3600e3) delete envois[c]; });
        return e.etat;
      } },
      journalEnvois: { label: 'Journal des envois', run: async () => journalEnvois },
      // Le Mac envoie la photo d'un contact (ou dit qu'il n'en a pas)
      photoMac: { label: 'Photo de contact (Mac)', run: async ({ h, jpg }) => {
        const nom = Buffer.from(String(h || ''), 'hex').toString('utf8');
        if (nom) garderPhoto(nom, jpg);
        return 'OK';
      } },
      // Paroles de la chanson qui joue
      top: { label: 'Top de la semaine', run: async () => top() },
      couleurs: { label: 'Couleurs de pochette', run: async ({ image, png, couleur }) => garderCouleurs(image, png, couleur) },
      karaoke: { label: 'Karaoké (Pont Télé)', run: async ({ cle }) => karaoke(cle ? String(cle) : '') },
      paroles: { label: 'Paroles', run: async ({ artiste, titre, album, duree }) => paroles(String(artiste || ''), String(titre || ''), String(album || ''), +duree || 0) },
      lu: { label: 'Marquer lu', run: async ({ id, qui }) => {
        const a = iphone(qui); a.notifs.forEach(n => { if (n.id === String(id)) n.nonLu = false; }); save(); return 'OK';
      } },

      // Interrupteur du Mac : l'éteint pour vrai (le Mac reçoit l'ordre à son prochain signal, aux 3 s).
      // Un Mac éteint ne peut pas être rallumé à distance : on le rallume avec son bouton.
      eteindre: { label: 'Éteindre le Mac', run: async ({ id }) => {
        const a = liste[id]; if (!a || !estMac(a)) throw new Error('Mac inconnu');
        if (Date.now() - (a.vu || 0) > 20000) throw new Error('Le Mac est déjà éteint');
        a.arret = Date.now(); delete a.erreurArret; return 'OK';
      } },
      // La page attend ici jusqu'à ce que quelque chose change (25 s au plus), au lieu de redemander sans arrêt
      changement: { label: 'Prochain changement', run: async ({ depuis }) => {
        const fin = Date.now() + 25000;
        let s = signe();
        while (s === String(depuis || '') && Date.now() < fin) {
          await new Promise(r => setTimeout(r, 200));
          s = signe();
        }
        return { signe: s };
      } },
      oublier: { label: 'Oublier', run: async ({ id }) => { delete liste[id]; save(); return 'Oublié'; } },
    },
    async status() {
      verifierSonnerie();
      // Alerte du panneau : l'appli Pont iPhone (qui envoie son journal) est plus vieille que la dernière version
      const pontVieux = pontDispo && pontDispo.pret && pontJournal && pontJournal.version && pontJournal.version !== pontDispo.nom
        && Date.now() - Date.parse(pontJournal.recu) < 600000 ? pontDispo.nom : '';
      return { appareils: vue(), adresse: adresse(), pontMaj: pontVieux,
               sonnerie: { configure: !!(po.user && po.token), active: !!po.receipt && Date.now() - (po.depuis || 0) < 600000, qui: po.qui || 'iphone' } };
    },
  };
};
