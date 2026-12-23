// Petit client local pour les appareils TP-Link Kasa (interrupteur gradateur HS220, prises HS103/KP125, etc.).
// Tout se passe sur le Wi-Fi de la maison, sans passer par le nuage :
//  - vieux micrologiciel : JSON « chiffré » XOR sur le port TCP 9999 (aucun mot de passe) ;
//  - micrologiciel récent : protocole KLAP sur HTTP (port 80), qui demande le courriel et le mot de passe
//    du compte Kasa / TP-Link. On essaie d'abord sans (appareil pas encore lié, identifiants par défaut).
// Même fonctionnement que la bibliothèque python-kasa (Home Assistant).
// Compatible Node 13 (tablette Android 6) : pas de fetch, pas de « ?. ».
const net = require('net');
const http = require('http');
const dgram = require('dgram');
const os = require('os');
const crypto = require('crypto');

// ---- Ancien protocole (port 9999) ----
function xorChiffrer(texte) {
  const b = Buffer.from(texte, 'utf8');
  let k = 171;
  for (let i = 0; i < b.length; i++) { b[i] = k ^ b[i]; k = b[i]; }
  return b;
}
function xorDechiffrer(buf) {
  const b = Buffer.from(buf);
  let k = 171;
  for (let i = 0; i < b.length; i++) { const c = b[i]; b[i] = k ^ c; k = c; }
  return b.toString('utf8');
}
function envoyerXor(ip, obj) {
  return new Promise((resolve, reject) => {
    const corps = xorChiffrer(JSON.stringify(obj));
    const tete = Buffer.alloc(4); tete.writeUInt32BE(corps.length, 0);
    const s = net.connect({ host: ip, port: 9999, timeout: 4000 });
    let recu = Buffer.alloc(0), fini = false;
    const fin = (err, val) => { if (fini) return; fini = true; s.destroy(); if (err) reject(err); else resolve(val); };
    s.on('connect', () => s.write(Buffer.concat([tete, corps])));
    s.on('data', d => {
      recu = Buffer.concat([recu, d]);
      if (recu.length >= 4 && recu.length >= 4 + recu.readUInt32BE(0)) {
        try { fin(null, JSON.parse(xorDechiffrer(recu.slice(4, 4 + recu.readUInt32BE(0))))); } catch (e) { fin(new Error('Réponse illisible')); }
      }
    });
    s.on('timeout', () => fin(Object.assign(new Error('L\'appareil ne répond pas'), { code: 'ETIMEDOUT' })));
    s.on('error', e => fin(e));
    s.on('close', () => fin(Object.assign(new Error('Connexion fermée'), { code: 'ECONNRESET' })));
  });
}

// ---- Protocole KLAP (port 80) ----
const sha256 = b => crypto.createHash('sha256').update(b).digest();
const sha1 = b => crypto.createHash('sha1').update(b).digest(); // NOSONAR : SHA-1 exigé par le protocole KLAP de TP-Link
const md5 = b => crypto.createHash('md5').update(b).digest(); // NOSONAR : MD5 exigé par le protocole KLAP de TP-Link
const cat = function () { return Buffer.concat(Array.prototype.slice.call(arguments)); };

// Identifiants par défaut utilisés par les appareils TP-Link pas encore liés à un compte
const PAR_DEFAUT = [
  ['', ''],
  [Buffer.from('a2FzYUB0cC1saW5rLm5ldA==', 'base64').toString(), Buffer.from('a2FzYVNldHVw', 'base64').toString()],
  [Buffer.from('dGVzdEB0cC1saW5rLm5ldA==', 'base64').toString(), Buffer.from('dGVzdA==', 'base64').toString()],
];
// Deux variantes : v1 (Kasa) et v2 (Tapo / Kasa plus récents)
const VARIANTES = [
  { auth: (u, p) => md5(cat(md5(Buffer.from(u)), md5(Buffer.from(p)))), h1: (l, r, a) => sha256(cat(l, a)), h2: (l, r, a) => sha256(cat(r, a)) },
  { auth: (u, p) => sha256(cat(sha1(Buffer.from(u)), sha1(Buffer.from(p)))), h1: (l, r, a) => sha256(cat(l, r, a)), h2: (l, r, a) => sha256(cat(r, l, a)) },
];

function post(ip, chemin, corps, cookie) {
  return new Promise((resolve, reject) => {
    const h = { 'Content-Type': 'application/octet-stream', 'Content-Length': corps.length, Accept: '*/*' };
    if (cookie) h.Cookie = cookie;
    const req = http.request({ host: ip, port: 80, path: chemin, method: 'POST', headers: h, timeout: 5000, agent: false }, res => {
      const m = [];
      res.on('data', c => m.push(c));
      res.on('end', () => resolve({ code: res.statusCode, corps: Buffer.concat(m), cookies: res.headers['set-cookie'] || [] }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('L\'appareil ne répond pas'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    req.end(corps);
  });
}

async function poigneeKlap(ip, identifiants) {
  const local = crypto.randomBytes(16);
  const r1 = await post(ip, '/app/handshake1', local);
  if (r1.code !== 200 || r1.corps.length < 48) throw new Error('Appareil Kasa refusé (étape 1 : ' + r1.code + ')');
  const distant = r1.corps.slice(0, 16), hashServeur = r1.corps.slice(16, 48);
  const cookie = r1.cookies.map(c => c.split(';')[0]).filter(c => /^TP_SESSIONID=/.test(c)).join('; ');
  const essais = [];
  if (identifiants && identifiants.email) {
    const e = identifiants.email.trim(), m = identifiants.mdp || '';
    essais.push([e, m]);
    if (e.toLowerCase() !== e) essais.push([e.toLowerCase(), m]);   // le compte TP-Link garde souvent le courriel en minuscules
  }
  PAR_DEFAUT.forEach(x => essais.push(x));
  for (const [u, p] of essais) {
    for (const v of VARIANTES) {
      const a = v.auth(u, p);
      if (!v.h1(local, distant, a).equals(hashServeur)) continue;
      const r2 = await post(ip, '/app/handshake2', v.h2(local, distant, a), cookie);
      if (r2.code !== 200) throw new Error('Appareil Kasa refusé (étape 2 : ' + r2.code + ')');
      const iv = sha256(cat(Buffer.from('iv'), local, distant, a));
      return {
        cookie,
        cle: sha256(cat(Buffer.from('lsk'), local, distant, a)).slice(0, 16),
        iv: iv.slice(0, 12),
        seq: iv.readInt32BE(28),
        sig: sha256(cat(Buffer.from('ldk'), local, distant, a)).slice(0, 28),
        debut: Date.now(),
      };
    }
  }
  throw Object.assign(new Error('Il faut le courriel et le mot de passe de ton compte Kasa'), { code: 'AUTH' });
}

async function envoyerKlap(s, ip, obj) {
  s.seq = s.seq >= 2147483647 ? -2147483648 : s.seq + 1;
  const seq = Buffer.alloc(4); seq.writeInt32BE(s.seq, 0);
  const ivSeq = cat(s.iv, seq);
  const c = crypto.createCipheriv('aes-128-cbc', s.cle, ivSeq); // NOSONAR : AES-CBC imposé par l'appareil (KLAP), signé par SHA-256
  const ct = cat(c.update(JSON.stringify(obj), 'utf8'), c.final());
  const r = await post(ip, '/app/request?seq=' + s.seq, cat(sha256(cat(s.sig, seq, ct)), ct), s.cookie);
  if (r.code !== 200) throw Object.assign(new Error('Session Kasa refusée (' + r.code + ')'), { code: 'SESSION' });
  const d = crypto.createDecipheriv('aes-128-cbc', s.cle, ivSeq); // NOSONAR : AES-CBC imposé par l'appareil (KLAP)
  return JSON.parse(cat(d.update(r.corps.slice(32)), d.final()).toString('utf8'));
}

// ---- Deux langages : l'ancien « IOT » (Kasa) et le nouveau « SMART » (Tapo, Kasa récents comme certaines HS220) ----
const TERMINAL = md5(crypto.randomBytes(16)).toString('base64');
function requeteSmart(methode, params) {
  const r = { method: methode, request_time_milis: Date.now(), terminal_uuid: TERMINAL };
  if (params) r.params = params;
  return r;
}
function depuisBase64(t) {
  try { const d = Buffer.from(String(t || ''), 'base64').toString('utf8'); return /^[\x20-\x7e\u00a0-\uffff]+$/.test(d) ? d : String(t || ''); } catch (e) { return String(t || ''); }
}
function infoIot(si) {
  return {
    on: si.relay_state === 1 || (si.light_state && si.light_state.on_off === 1) || false,
    gradateur: typeof si.brightness === 'number', lum: si.brightness, nom: si.alias, modele: si.model, mac: si.mac,
  };
}
function infoSmart(x) {
  return { on: !!x.device_on, gradateur: typeof x.brightness === 'number', lum: x.brightness, nom: depuisBase64(x.nickname), modele: x.model, mac: x.mac };
}
function reponseSmart(r) {
  if (!r || r.error_code !== 0) throw new Error('L\'interrupteur refuse la commande (code ' + (r && r.error_code) + ')');
  return r.result || {};
}

// ---- Un appareil : choisit tout seul le bon protocole ----
function appareil(ip, identifiants) {
  let mode = null, session = null; // mode : 'xor' ou 'klap'
  async function klap(obj) {
    if (!session || Date.now() - session.debut > 20 * 3600e3) session = await poigneeKlap(ip, identifiants());
    try { return await envoyerKlap(session, ip, obj); } catch (e) {
      session = await poigneeKlap(ip, identifiants());   // session expirée : on refait la poignée de main une fois
      return envoyerKlap(session, ip, obj);
    }
  }
  let langue = null; // 'iot' ou 'smart'
  const api = {
    // État lu, dans le même format pour les deux langages : { on, gradateur, lum, nom, modele, mac }
    async lire() {
      if (langue !== 'smart') {
        const r = await api.envoyer({ system: { get_sysinfo: {} } });
        if (r && r.system && r.system.get_sysinfo) { langue = 'iot'; return infoIot(r.system.get_sysinfo); }
      }
      const x = reponseSmart(await api.envoyer(requeteSmart('get_device_info')));
      langue = 'smart';
      return infoSmart(x);
    },
    // on : true/false/undefined ; lum : 1-100 ou undefined (monter la lumière l'allume)
    async regler(on, lum) {
      if (!langue) await api.lire();
      if (langue === 'smart') {
        const p = {};
        if (on !== undefined) p.device_on = !!on;
        if (lum !== undefined) { p.brightness = lum; if (on === undefined) p.device_on = true; }
        return reponseSmart(await api.envoyer(requeteSmart('set_device_info', p)));
      }
      const cmd = {};
      if (on !== undefined) cmd.system = { set_relay_state: { state: on ? 1 : 0 } };
      if (lum !== undefined) {
        cmd['smartlife.iot.dimmer'] = { set_brightness: { brightness: lum } };
        if (on === undefined) cmd.system = { set_relay_state: { state: 1 } };
      }
      return api.envoyer(cmd);
    },
    set ip(v) { if (v !== ip) { ip = v; session = null; mode = null; langue = null; } },
    get mode() { return mode; },
    oublierSession() { session = null; },
    // Une requête à la fois par appareil : sinon deux réglages d'intensité peuvent arriver dans le désordre
    envoyer(obj) {
      const p = file.then(() => envoyerMaintenant(obj));
      file = p.catch(() => null);
      return p;
    },
  };
  let file = Promise.resolve();
  async function envoyerMaintenant(obj) {
    if (mode === 'klap') return klap(obj);
    if (mode === 'xor') return envoyerXor(ip, obj);
    try { const r = await envoyerXor(ip, obj); mode = 'xor'; return r; } catch (e) {
      const r = await klap(obj); mode = 'klap'; return r;
    }
  }
  return api;
}

// ---- Trouver les appareils Kasa sur le Wi-Fi (diffusion UDP) ----
// Les appareils récents (KLAP) ne répondent qu'à une demande qui contient une clé publique RSA (comme python-kasa).
function crc32(buf) {
  let c, crc = 0xFFFFFFFF;
  for (const octet of buf) {
    c = (crc ^ octet) & 0xFF;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
let clePublique = null;
function requeteDecouverteAes() {
  if (!clePublique) {
    clePublique = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
  }
  const corps = Buffer.from(JSON.stringify({ params: { rsa_key: clePublique } }), 'utf8');
  const tete = Buffer.alloc(16);
  tete.writeUInt8(2, 0); tete.writeUInt8(0, 1); tete.writeUInt16BE(1, 2); tete.writeUInt16BE(corps.length, 4);
  tete.writeUInt8(17, 6); tete.writeUInt8(0, 7); crypto.randomBytes(4).copy(tete, 8); tete.writeUInt32BE(0x5A6B7C8D, 12);
  const q = Buffer.concat([tete, corps]);
  q.writeUInt32BE(crc32(q), 12);
  return q;
}
function adressesDiffusion() {
  const l = ['255.255.255.255'];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach(k => ifs[k].forEach(a => {
    if (a.family !== 'IPv4' || a.internal || !a.netmask) return;
    const ip = a.address.split('.').map(Number), m = a.netmask.split('.').map(Number);
    l.push(ip.map((o, i) => (o & m[i]) | (~m[i] & 255)).join('.'));
  }));
  return l.filter((x, i) => l.indexOf(x) === i);
}
function rien() { /* réponse d'envoi UDP ignorée */ }
function paquetsDecouverte() {
  const l = [
    [xorChiffrer(JSON.stringify({ system: { get_sysinfo: {} } })), 9999],
    [Buffer.from('020000010000000000000000463cb5d3', 'hex'), 20002],
  ];
  try { const q = requeteDecouverteAes(); l.push([q, 20002], [q, 20004]); } catch (e) { /* sans RSA : on garde les anciennes demandes */ }
  return l;
}
function diffuser(sock, paquets) {
  for (const a of adressesDiffusion()) for (const [q, port] of paquets) sock.send(q, port, a, rien);
}
function decouvrir(duree) {
  return new Promise(resolve => {
    const trouves = {};
    const sock = dgram.createSocket('udp4');
    const finir = () => { try { sock.close(); } catch (e) {} resolve(Object.keys(trouves).map(k => trouves[k])); };
    sock.on('error', finir);
    sock.on('message', (msg, rinfo) => {
      try {
        if (rinfo.port === 9999) {
          const j = JSON.parse(xorDechiffrer(msg));
          const si = j.system && j.system.get_sysinfo;
          if (si) trouves[rinfo.address] = { ip: rinfo.address, nom: si.alias, modele: si.model, mac: si.mac };
        } else if (msg.length > 16) {
          const j = JSON.parse(msg.slice(16).toString('utf8'));
          const x = j.result || {};
          if (!/^IOT\./.test(x.device_type || '')) return;  // garde seulement les appareils Kasa (pas les Tapo)
          if (!trouves[rinfo.address]) trouves[rinfo.address] = { ip: x.ip || rinfo.address, nom: '', modele: x.device_model, mac: x.mac };
        }
      } catch (e) {}
    });
    sock.bind(() => {
      try { sock.setBroadcast(true); } catch (e) {}
      const paquets = paquetsDecouverte();
      diffuser(sock, paquets); setTimeout(diffuser, 800, sock, paquets);
      setTimeout(finir, duree || 3000);
    });
  });
}

// ---- Plan B : essayer chaque adresse du réseau (quand la diffusion UDP ne passe pas) ----
function portOuvert(ip, port, ms) {
  return new Promise(resolve => {
    const s = net.connect({ host: ip, port, timeout: ms });
    const fin = ok => { s.destroy(); resolve(ok); };
    s.on('connect', () => fin(true)); s.on('timeout', () => fin(false)); s.on('error', () => fin(false));
  });
}
async function sonder(ip) {
  if (await portOuvert(ip, 9999, 700)) {
    try {
      const si = (await envoyerXor(ip, { system: { get_sysinfo: {} } })).system.get_sysinfo;
      if (si) return { ip, nom: si.alias, modele: si.model, mac: si.mac };
    } catch (e) { /* port 9999 ouvert mais pas un appareil Kasa : on essaie le port 80 */ }
  }
  if (await portOuvert(ip, 80, 700)) {
    try {
      const r = await post(ip, '/app/handshake1', crypto.randomBytes(16));
      if (r.code === 200 && r.corps.length === 48) return { ip, nom: '', modele: '' };   // seul un appareil KLAP répond ça
    } catch (e) { /* serveur web ordinaire (routeur, imprimante…) : pas un appareil Kasa */ }
  }
  return null;
}
function adressesReseau() {
  const ips = [], ifs = os.networkInterfaces();
  const miennes = Object.keys(ifs).map(k => ifs[k]).flat()
    .filter(a => a.family === 'IPv4' && !a.internal && /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(a.address));
  for (const a of miennes) {
    const base = a.address.replace(/\.\d+$/, '.');
    for (let i = 1; i < 255; i++) if (base + i !== a.address && !ips.includes(base + i)) ips.push(base + i);
  }
  return ips;
}
async function scanner(ipsConnues) {
  const ips = adressesReseau();
  const trouves = [], connus = ipsConnues || [];
  let i = 0;
  async function travailleur() {
    while (i < ips.length) {
      const ip = ips[i++];
      if (connus.includes(ip)) continue;
      const t = await sonder(ip).catch(() => null);
      if (t) trouves.push(t);
    }
  }
  const w = []; for (let n = 0; n < 48; n++) w.push(travailleur());
  await Promise.all(w);
  return trouves;
}

module.exports = { appareil, decouvrir, scanner, adressesDiffusion, adressesReseau };
