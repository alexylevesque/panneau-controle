// Maison > Wi-Fi : redémarrer la box Internet Bell (Giga Hub, Home Hub 3000/4000 — modems Sagemcom).
// On parle à la box comme sa page d'administration (http://192.168.2.1) : connexion « admin » + mot de passe, puis « reboot ».
// Le mot de passe de la box reste sur la tablette (box.json, jamais dans le code).
// Compatible Node 13 (tablette Android 6) : pas de fetch, pas de « ?. ».
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const qs = require('querystring');

const FILE = path.join(__dirname, '..', '..', 'box.json');
const ENDPOINT = '/cgi/json-req';

function passerelle() {
  try {
    const l = fs.readFileSync('/proc/net/route', 'utf8').split('\n').map(x => x.trim().split(/\s+/)).filter(x => x[1] === '00000000')[0];
    if (l) { const h = l[2]; return [6, 4, 2, 0].map(i => Number.parseInt(h.substr(i, 2), 16)).join('.'); }
  } catch (e) {}
  return '192.168.2.1';
}

function poste(ip, chemin, form, cookie) {
  return new Promise((resolve, reject) => {
    const corps = qs.stringify(form);
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(corps) };
    if (cookie) headers.Cookie = cookie;
    const req = http.request({ host: ip, port: 80, path: chemin, method: 'POST', headers, timeout: 8000 }, res => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => resolve({ code: res.statusCode, texte: d, cookies: res.headers['set-cookie'] || [] }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('La box ne répond pas'), { code: 'TIMEOUT' })));
    req.on('error', reject);
    req.end(corps);
  });
}

// ---- Ancienne API (json-req) : Home Hub 3000/4000 (md5), Giga Hub (sha512) ----
function sessionJson(ip, mdp, algo) {
  const h = v => crypto.createHash(algo).update(v, 'utf8').digest('hex');
  const s = { id: 0, nonce: '', req: -1, mdpHash: h(mdp) };
  async function envoyer(actions, priority) {
    s.req += 1;
    const cnonce = crypto.randomBytes(4).readUInt32BE(0) % 500000;
    const cred = h('admin:' + s.nonce + ':' + s.mdpHash);
    const auth = h(cred + ':' + s.req + ':' + cnonce + ':JSON:' + ENDPOINT);
    const req = { request: { id: s.req, 'session-id': s.id, priority: !!priority, actions, cnonce, 'auth-key': auth } };
    const r = await poste(ip, ENDPOINT, { req: JSON.stringify(req) });
    if (r.code === 404 || /<html/i.test(r.texte)) throw Object.assign(new Error('Pas d\'API json-req'), { rest: true });
    let j; try { j = JSON.parse(r.texte); } catch (e) { throw new Error('Réponse bizarre de la box'); }
    const err = j.reply && j.reply.error && j.reply.error.description;
    if (err && err !== 'XMO_REQUEST_NO_ERR') {
      if (/AUTHENTICATION|ACCESS_RESTRICTION/.test(err)) throw Object.assign(new Error('Mot de passe de la box refusé'), { auth: true });
      if (/LOGIN_RETRY/.test(err)) throw new Error('Trop d\'essais : la box bloque la connexion quelques minutes');
      throw new Error('La box a répondu : ' + err);
    }
    return j;
  }
  return {
    async connexion() {
      const j = await envoyer([{ id: 0, method: 'logIn', parameters: { user: 'admin', persistent: true,
        'session-options': { nss: [{ name: 'gtw', uri: 'http://sagemcom.com/gateway-data' }], language: 'ident', // NOSONAR : identifiant exigé par la box, pas une connexion
          'context-flags': { 'get-content-name': true, 'local-time': true }, 'capability-depth': 2,
          'capability-flags': { name: true, 'default-value': false, restriction: true, description: false },
          'time-format': 'ISO_8601', 'write-only-string': '_XMO_WRITE_ONLY_', 'undefined-write-only-string': '_XMO_UNDEFINED_WRITE_ONLY_' } } }], true);
      const p = j.reply.actions[0].callbacks[0].parameters;
      if (!p || p.id === undefined || p.nonce === undefined) throw Object.assign(new Error('Mot de passe de la box refusé'), { auth: true });
      s.id = p.id; s.nonce = p.nonce;
    },
    redemarrer() { return envoyer([{ id: 0, method: 'reboot', xpath: 'Device', parameters: { source: 'GUI' } }]); },
  };
}

// ---- Nouvelle API (REST) : Giga Hub avec un firmware récent ----
function sessionRest(ip, mdp) {
  let cookie = '';
  return {
    async connexion() {
      const r = await poste(ip, '/api/v1/login', { login: 'admin', password: mdp });
      if (r.code === 401 || r.code === 403) throw Object.assign(new Error('Mot de passe de la box refusé'), { auth: true });
      if (r.code !== 200 && r.code !== 204) throw new Error('La box a refusé la connexion (' + r.code + ')');
      cookie = r.cookies.map(c => c.split(';')[0]).join('; ');
    },
    async redemarrer() {
      const r = await poste(ip, '/api/v1/device/reboot', { _: '' }, cookie);
      if (r.code !== 200 && r.code !== 204) throw new Error('La box a refusé le redémarrage (' + r.code + ')');
    },
  };
}

async function ouvrir(ip, mdp) {
  let derniere;
  for (const algo of ['sha512', 'md5']) {
    const s = sessionJson(ip, mdp, algo);
    try { await s.connexion(); return s; } catch (e) {
      derniere = e;
      if (e.rest) break;
      if (!e.auth) throw e;
    }
  }
  const s = sessionRest(ip, mdp);
  try { await s.connexion(); return s; } catch (e) { throw derniere && derniere.auth ? derniere : e; }
}

function repond(ip) {
  return new Promise(resolve => {
    const s = net.connect({ host: ip, port: 80, timeout: 1500 });
    const fin = ok => { s.destroy(); resolve(ok); };
    s.on('connect', () => fin(true)); s.on('error', () => fin(false)); s.on('timeout', () => fin(false));
  });
}

module.exports = () => {
  let data = { ip: '', mdp: '' };
  try { data = Object.assign(data, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) {}
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(data)); } catch (e) {} };
  const ip = () => data.ip || passerelle();

  // Suivi du redémarrage : « coupee » quand la box arrête de répondre, « fini » quand elle revient
  let suivi = null;
  function suivre() {
    suivi = { debut: Date.now(), coupee: false, fini: 0 };
    const t = setInterval(async () => {
      if (!suivi || suivi.fini) return clearInterval(t);
      const ok = await repond(ip());
      if (!ok) suivi.coupee = true;
      else if (suivi.coupee || Date.now() - suivi.debut > 60000) { suivi.fini = Date.now(); }
      if (Date.now() - suivi.debut > 10 * 60000) { suivi.fini = Date.now(); suivi.longue = true; }
    }, 3000);
  }

  return {
    name: 'Box Internet',
    icon: '📡',
    actions: {
      config: {
        label: 'Mot de passe de la box',
        run: async (p) => {
          const mdp = String(p.mdp || '');
          if (!mdp) throw new Error('Entre le mot de passe de la box');
          const adr = String(p.ip || '').trim() || data.ip;
          await ouvrir(adr || passerelle(), mdp);   // vérifie avant d'enregistrer
          data.mdp = mdp; data.ip = adr || ''; save();
          return 'Mot de passe vérifié ✓';
        },
      },
      redemarrer: {
        label: 'Redémarrer la box',
        run: async () => {
          if (!data.mdp) throw new Error('Entre d\'abord le mot de passe de la box');
          if (suivi && !suivi.fini) throw new Error('La box redémarre déjà');
          const s = await ouvrir(ip(), data.mdp);
          try { await s.redemarrer(); } catch (e) {
            // La box coupe parfois la connexion avant de répondre : c'est qu'elle redémarre
            if (!/ECONNRESET|socket hang up|TIMEOUT/.test(e.code || e.message)) throw e;
          }
          suivre();
          return 'La box redémarre. Internet revient dans 3 à 5 minutes.';
        },
      },
    },
    async status() {
      const r = { configure: !!data.mdp, ip: ip() };
      if (suivi) {
        r.redemarrage = { depuis: Math.round((Date.now() - suivi.debut) / 1000), coupee: suivi.coupee, fini: !!suivi.fini, longue: !!suivi.longue };
        if (suivi.fini && Date.now() - suivi.fini > 60000) suivi = null;
      }
      return r;
    },
  };
};
