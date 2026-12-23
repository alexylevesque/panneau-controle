// Petit client local pour la télécommande infrarouge BroadLink RM4 mini (avec câble capteur HTS2).
// Tout se passe sur le Wi-Fi de la maison (UDP, port 80), sans passer par le nuage de BroadLink.
// Même protocole que la bibliothèque python-broadlink (Home Assistant).
// Compatible Node 13 (tablette Android 6) : pas de fetch, pas de « ?. ».
const crypto = require('crypto');
const dgram = require('dgram');
const { adressesDiffusion, adressesReseau } = require('../prises/kasa');

const PORT = 80;
// Clé et vecteur de départ, publics et identiques sur tous les BroadLink : l'appareil donne ensuite sa vraie clé
const CLE_DEPART = Buffer.from('097628343fe99e23765c1513accf8b02', 'hex');
const VECTEUR = Buffer.from('562e17996d093d28ddb3ba695a2e6f58', 'hex');
const MODELES = {
  0x51DA: 'RM4 mini', 0x5209: 'RM4 TV mate', 0x520C: 'RM4 mini', 0x520D: 'RM4C mini', 0x5211: 'RM4C mate', 0x5212: 'RM4 TV mate',
  0x5216: 'RM4 mini', 0x521C: 'RM4 mini', 0x6070: 'RM4C mini', 0x610E: 'RM4 mini', 0x610F: 'RM4C mini', 0x62BC: 'RM4 mini',
  0x62BE: 'RM4C mini', 0x6364: 'RM4S', 0x648D: 'RM4 mini', 0x6539: 'RM4C mini', 0x653A: 'RM4 mini',
  0x520B: 'RM4 pro', 0x5213: 'RM4 pro', 0x5218: 'RM4C pro', 0x6026: 'RM4 pro', 0x6184: 'RM4C pro', 0x61A2: 'RM4 pro', 0x649B: 'RM4 pro', 0x653C: 'RM4 pro',
};
const CMD = { envoyer: 0x02, apprendre: 0x03, lireCode: 0x04, capteurs: 0x24 };

function somme(b) { let s = 0xBEAF; for (const o of b) s += o; return s & 0xFFFF; }
function chiffrer(cle, b) {
  const c = crypto.createCipheriv('aes-128-cbc', cle, VECTEUR); // NOSONAR : AES-CBC et vecteur fixe imposés par l'appareil
  c.setAutoPadding(false);
  const plein = Buffer.concat([b, Buffer.alloc((16 - b.length % 16) % 16)]);
  return Buffer.concat([c.update(plein), c.final()]);
}
function dechiffrer(cle, b) {
  const d = crypto.createDecipheriv('aes-128-cbc', cle, VECTEUR); // NOSONAR : AES-CBC et vecteur fixe imposés par l'appareil
  d.setAutoPadding(false);
  return Buffer.concat([d.update(b), d.final()]);
}

// Envoie un paquet et attend la réponse. L'UDP peut se perdre : on renvoie aux « relance » ms.
function echanger(ip, paquet, relance, duree) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    let minuterie = null, fin = null, fini = false;
    const finir = (err, val) => {
      if (fini) return;
      fini = true;
      clearInterval(minuterie); clearTimeout(fin);
      try { s.close(); } catch (e) { /* déjà fermé */ }
      if (err) reject(err); else resolve(val);
    };
    const envoi = () => s.send(paquet, PORT, ip, e => { if (e) finir(e); });
    s.on('error', e => finir(e));
    s.on('message', (m, r) => {
      if (r.address !== ip || m.length < 0x30) return;
      const recu = m.readUInt16LE(0x20), c = Buffer.from(m);
      c.writeUInt16LE(0, 0x20);
      if (somme(c) === recu) finir(null, m);
    });
    minuterie = setInterval(envoi, relance);
    fin = setTimeout(() => finir(Object.assign(new Error('Le RM4 ne répond pas (débranché, ou Wi-Fi coupé)'), { code: 'ETIMEDOUT' })), duree);
    envoi();
  });
}

function erreurAppareil(code) {
  const m = {
    '-1': 'Le RM4 refuse la connexion. Dans l\'appli BroadLink, désactive le verrouillage de l\'appareil (« Lock device »)',
    '-4': 'Le RM4 ne connaît pas cette commande',
  };
  return Object.assign(new Error(m[code] || 'Erreur du RM4 (code ' + code + ')'), { code });
}
function verifier(rep) {
  const code = rep.readInt16LE(0x22);
  if (code !== 0) throw erreurAppareil(code);
}

// a : { ip, mac (hex, 12 caractères), type }
function appareil(a) {
  let cle = CLE_DEPART, id = 0, connecte = false;
  let compteur = crypto.randomBytes(2).readUInt16LE(0) | 0x8000;
  let file = Promise.resolve();

  async function paquet(genre, contenu, relance, duree) {
    compteur = ((compteur + 1) | 0x8000) & 0xFFFF;
    const t = Buffer.alloc(0x38);
    Buffer.from('5aa5aa555aa5aa55', 'hex').copy(t, 0);
    t.writeUInt16LE(a.type, 0x24); t.writeUInt16LE(genre, 0x26); t.writeUInt16LE(compteur, 0x28);
    Buffer.from(a.mac, 'hex').reverse().copy(t, 0x2A);
    t.writeUInt32LE(id, 0x30); t.writeUInt16LE(somme(contenu), 0x34);
    const p = Buffer.concat([t, chiffrer(cle, contenu)]);
    p.writeUInt16LE(somme(p), 0x20);
    const rep = await echanger(a.ip, p, relance || 1000, duree || 5000);
    verifier(rep);
    return dechiffrer(cle, rep.slice(0x38));
  }
  async function connexion() {
    cle = CLE_DEPART; id = 0; connecte = false;
    const c = Buffer.alloc(0x50);
    c.fill(0x31, 0x04, 0x14); c[0x1E] = 1; c[0x2D] = 1; c.write('Test 1', 0x30);
    const r = await paquet(0x65, c);
    id = r.readUInt32LE(0); cle = Buffer.from(r.slice(4, 0x14)); connecte = true;
  }
  async function commande(cmd, donnees, relance) {
    const d = donnees || Buffer.alloc(0), tete = Buffer.alloc(6);
    tete.writeUInt16LE(d.length + 4, 0); tete.writeUInt32LE(cmd, 2);
    const contenu = Buffer.concat([tete, d]);
    if (!connecte) await connexion();
    let r;
    try { r = await paquet(0x6A, contenu, relance); } catch (e) {
      if (![-1, -2, -7].includes(e.code)) throw e;
      await connexion();                 // clé expirée (le RM4 a redémarré) : on se reconnecte une fois
      r = await paquet(0x6A, contenu, relance);
    }
    return r.slice(6, r.readUInt16LE(0) + 2);
  }
  // Une commande à la fois, dans l'ordre
  function enFile(fn) { const p = file.then(fn); file = p.catch(() => null); return p; }

  return {
    // { temp, hum }, ou null si le câble capteur n'est pas branché (tout est à zéro)
    capteurs: () => enFile(async () => {
      const r = await commande(CMD.capteurs);
      if (r.length < 4) return null;
      const temp = r.readInt8(0) + r.readInt8(1) / 100, hum = r[2] + r[3] / 100;
      return temp === 0 && hum === 0 ? null : { temp, hum };
    }),
    // Relance plus lente : un paquet envoyé en double pourrait allumer puis éteindre l'appareil
    envoyer: code => enFile(() => commande(CMD.envoyer, code, 2500)),
    apprendre: () => enFile(() => commande(CMD.apprendre)),
    // Le code capté, ou null tant qu'aucun bouton n'a été pressé
    lireCode: () => enFile(async () => {
      try { const r = await commande(CMD.lireCode); return r.length > 4 ? r : null; } catch (e) {
        if (e.code === -5 || e.code === -10) return null;
        throw e;
      }
    }),
  };
}

// Les micrologiciels récents redémarrent si le nuage est injoignable, sauf s'ils reçoivent ce signal aux 2 minutes
function signal(ip) {
  const s = dgram.createSocket('udp4'), p = Buffer.alloc(0x30);
  p[0x26] = 1;
  const fermer = () => { try { s.close(); } catch (e) { /* déjà fermé */ } };
  s.on('error', fermer);
  s.send(p, PORT, ip, fermer);
}

// ---- Trouver les BroadLink sur le Wi-Fi ----
function bonjour() {
  const p = Buffer.alloc(0x30), d = new Date();
  p.writeInt32LE(Math.trunc(-d.getTimezoneOffset() / 60), 0x08);
  p.writeUInt16LE(d.getFullYear(), 0x0C);
  p[0x0E] = d.getMinutes(); p[0x0F] = d.getHours(); p[0x10] = d.getFullYear() % 100;
  p[0x11] = d.getDay() || 7; p[0x12] = d.getDate(); p[0x13] = d.getMonth() + 1;
  p[0x26] = 6;
  p.writeUInt16LE(somme(p), 0x20);
  return p;
}
function lireBonjour(m, ip) {
  const type = m.readUInt16LE(0x34);
  return {
    ip, type, mac: Buffer.from(m.slice(0x3A, 0x40)).reverse().toString('hex'),
    nom: m.slice(0x40).toString('utf8').split('\0')[0], modele: MODELES[type] || '', verrou: m.length > 0x7F && !!m[0x7F],
  };
}
// Sans adresse : diffusion, puis chaque adresse du réseau (Android bloque parfois la diffusion)
function decouvrir(ip, duree) {
  return new Promise(resolve => {
    const trouves = {}, s = dgram.createSocket('udp4');
    let fini = false;
    const finir = () => {
      if (fini) return;
      fini = true;
      try { s.close(); } catch (e) { /* déjà fermé */ }
      resolve(Object.keys(trouves).map(k => trouves[k]));
    };
    const envoyer = liste => { if (!fini) liste.forEach(x => s.send(bonjour(), PORT, x, () => { /* adresse injoignable : ignorée */ })); };
    s.on('error', finir);
    s.on('message', (m, r) => {
      if (m.length < 0x40) return;
      const t = lireBonjour(m, r.address);
      trouves[t.mac] = t;
      if (ip) finir();
    });
    s.bind(() => {
      try { s.setBroadcast(true); } catch (e) { /* diffusion refusée : on passe par les adresses */ }
      envoyer(ip ? [ip] : adressesDiffusion());
      setTimeout(() => envoyer(ip ? [ip] : adressesDiffusion().concat(adressesReseau())), 800);
      setTimeout(finir, duree || 4000);
    });
  });
}

// Combien de temps dure un code infrarouge, en ms : 0x26, nombre de reprises, longueur, puis des durées de 1/32768 s
function duree(code) {
  const fin = Math.min(code.length, 4 + code.readUInt16LE(2));
  let total = 0, i = 4;
  while (i < fin) {
    if (code[i]) { total += code[i]; i += 1; }
    else { total += i + 2 < fin ? code.readUInt16BE(i + 1) : 0; i += 3; }
  }
  return Math.min(1500, Math.round(total * (code[1] + 1) * 1000 / 32768));
}

module.exports = { duree, appareil, decouvrir, signal, MODELES };
