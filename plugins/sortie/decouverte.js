// Trouve les haut-parleurs Google Cast sur le Wi-Fi.
// 1. On les appelle (mDNS, comme l'appli Google Home) : rapide, et les groupes de haut-parleurs répondent aussi.
// 2. Si personne ne répond (pare-feu, box qui bloque), on essaie chaque adresse du réseau.
const dgram = require('dgram');
const http = require('http');
const net = require('net');
const os = require('os');

const SERVICE = '_googlecast._tcp.local';
const MDNS = '224.0.0.251'; // NOSONAR : adresse fixe du mDNS, la même partout
const PORT = 8009;
const ECOUTE = 2500;

// Cartes du vrai réseau (pas Docker, ni un VPN)
function cartes() {
  const l = [];
  for (const [nom, adresses] of Object.entries(os.networkInterfaces())) {
    if (/^(docker|br-|veth|virbr|tailscale|tun|wg)/.test(nom)) continue;
    l.push(...adresses.filter(a => a.family === 'IPv4' && !a.internal).map(a => a.address));
  }
  return l;
}

// ---- mDNS ----
function question() {
  const noms = SERVICE.split('.').map(p => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)]));
  // 1 question, type PTR (12), « réponds-moi directement » (0x8001)
  return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...noms, Buffer.from([0, 0, 12, 0x80, 1])]);
}
function lireNom(b, i) {
  const parts = [];
  let fin = 0;
  for (let sauts = 0; sauts < 64; sauts++) {
    const n = b[i];
    if (!n) return { nom: parts.join('.'), fin: fin || i + 1 };
    if (n >= 192) { fin = fin || i + 2; i = (n & 63) * 256 + b[i + 1]; continue; }
    parts.push(b.toString('utf8', i + 1, i + 1 + n));
    i += n + 1;
  }
  throw new Error('nom illisible');
}
function lireTxt(b, i, fin) {
  const r = {};
  while (i < fin) {
    const s = b.toString('utf8', i + 1, i + 1 + b[i]), e = s.indexOf('=');
    if (e > 0) r[s.slice(0, e)] = s.slice(e + 1);
    i += b[i] + 1;
  }
  return r;
}
function lireReponse(b) {
  let i = 12;
  for (let q = b.readUInt16BE(4); q > 0; q--) i = lireNom(b, i).fin + 4;
  const r = { srv: null, txt: null };
  for (let n = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10); n > 0; n--) {
    const x = lireNom(b, i);
    const type = b.readUInt16BE(x.fin), debut = x.fin + 10, fin = debut + b.readUInt16BE(x.fin + 8);
    const nous = x.nom.endsWith(SERVICE);
    if (type === 33 && nous) r.srv = b.readUInt16BE(debut + 4);
    else if (type === 16 && nous) r.txt = lireTxt(b, debut, fin);
    i = fin;
  }
  return r;
}
const nettoyerId = id => String(id || '').replace(/^uuid:/, '').replaceAll('-', '').toLowerCase();

function appeler() {
  const trouves = {};
  const recevoir = (m, de) => {
    try {
      const { srv, txt } = lireReponse(m);
      if (srv && txt && txt.id) trouves[nettoyerId(txt.id)] = { id: nettoyerId(txt.id), nom: txt.fn || de.address, modele: txt.md || '', ip: de.address, port: srv };
    } catch (e) { /* message mDNS d'un autre appareil, ou coupé */ }
  };
  const prises = cartes().map(ip => {
    const s = dgram.createSocket('udp4');
    s.on('error', () => {}); s.on('message', recevoir);
    s.bind(0, ip, () => {
      const envoyer = () => { try { s.send(question(), 5353, MDNS); } catch (e) { /* prise déjà fermée */ } };
      envoyer(); setTimeout(envoyer, 600);
    });
    return s;
  });
  return new Promise(resolve => setTimeout(() => {
    prises.forEach(s => { try { s.close(); } catch (e) { /* jamais ouverte */ } });
    resolve(Object.values(trouves));
  }, ECOUTE));
}

// ---- Une adresse à la fois ----
function repond(ip) {
  return new Promise(resolve => {
    const s = net.connect({ host: ip, port: PORT });
    const fin = ok => { s.destroy(); resolve(ok); };
    s.setTimeout(1200, () => fin(false));
    s.on('connect', () => fin(true)); s.on('error', () => fin(false));
  });
}
function identite(ip) {
  return new Promise(resolve => {
    const url = 'http://' + ip + ':8008/setup/eureka_info?params=name,device_info'; // NOSONAR : les haut-parleurs n'offrent que http ici
    const req = http.get(url, { timeout: 3000 }, r => {
      let d = '';
      r.on('data', c => { if (d.length < 65536) d += c; });
      r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { resolve({}); } });
    });
    req.on('error', () => resolve({})).on('timeout', () => req.destroy());
  });
}
async function fouiller() {
  const adresses = [];
  cartes().forEach(ip => {
    const base = ip.slice(0, ip.lastIndexOf('.') + 1);
    for (let i = 1; i < 255; i++) if (base + i !== ip) adresses.push(base + i);
  });
  const ouverts = [];
  await Promise.all(adresses.map(async ip => { if (await repond(ip)) ouverts.push(ip); }));
  return Promise.all(ouverts.map(async ip => {
    const x = await identite(ip), d = x.device_info || {};
    return { id: nettoyerId(d.ssdp_udn) || ip, nom: x.name || ip, modele: d.model_name || '', ip, port: PORT };
  }));
}

async function chercher() {
  const l = await appeler();
  return (l.length ? l : await fouiller()).sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
}

module.exports = { chercher, lireReponse };
