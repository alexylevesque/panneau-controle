// Petit client pour le nuage Tuya / Smart Life (les barres et prises Geeni sont des appareils Tuya).
// Même connexion que l'intégration Tuya de Home Assistant : on scanne un code QR avec l'appli Smart Life,
// pas besoin de compte développeur Tuya. Les requêtes sont signées et chiffrées (AES-GCM) comme le fait
// le SDK officiel « tuya-device-sharing-sdk ».
// Compatible Node 13 (tablette Android 6) : pas de fetch, pas de « ?. », pas de crypto.randomUUID.
const https = require('https');
const crypto = require('crypto');

const CLIENT_ID = 'HA_3y9q4ak7g4ephrvke';
const SCHEMA = 'haauthorize';
const LOGIN_HOTE = 'apigw.iotbing.com';

function requete(methode, url, corps, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const donnees = corps === undefined ? null : JSON.stringify(corps);
    const h = Object.assign({}, headers || {});
    if (donnees !== null) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(donnees); }
    const req = https.request({ host: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: methode, headers: h, timeout: 12000 }, res => {
      const morceaux = [];
      res.on('data', c => morceaux.push(c));
      res.on('end', () => {
        const t = Buffer.concat(morceaux).toString('utf8');
        let j = null; try { j = JSON.parse(t); } catch (e) {}
        if (!j) return reject(new Error('Réponse bizarre du nuage Smart Life (' + res.statusCode + ')'));
        resolve(j);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Le nuage Smart Life ne répond pas (Internet coupé?)')));
    req.on('error', e => reject(new Error('Impossible de joindre Smart Life : ' + e.message)));
    if (donnees !== null) req.write(donnees);
    req.end();
  });
}

// ---- Connexion par code QR ----
function demanderQr(userCode) {
  return requete('POST', 'https://' + LOGIN_HOTE + '/v1.0/m/life/home-assistant/qrcode/tokens?clientid=' + CLIENT_ID +
    '&usercode=' + encodeURIComponent(userCode) + '&schema=' + SCHEMA);
}
function resultatQr(jeton, userCode) {
  return requete('GET', 'https://' + LOGIN_HOTE + '/v1.0/m/life/home-assistant/qrcode/tokens/' + encodeURIComponent(jeton) +
    '?clientid=' + CLIENT_ID + '&usercode=' + encodeURIComponent(userCode));
}
// Le texte du code QR que l'appli Smart Life sait lire
function texteQr(jeton) { return 'tuyaSmart--qrLogin?token=' + jeton; }

// ---- Chiffrement et signature (copie fidèle du SDK) ----
function sansBarreFinale(u) {
  let s = String(u || '');
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}
function uuid4() {
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return h.substr(0, 8) + '-' + h.substr(8, 4) + '-' + h.substr(12, 4) + '-' + h.substr(16, 4) + '-' + h.substr(20);
}
function nonce12() {
  const t = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678';
  let n = ''; const r = crypto.randomBytes(12);
  for (let i = 0; i < 12; i++) n += t[r[i] % t.length];
  return n;
}
function secretDe(rid, hashKey) {
  return crypto.createHmac('sha256', Buffer.from(rid, 'utf8')).update(hashKey, 'utf8').digest('hex').substr(0, 16);
}
function chiffrer(texte, secret, nonceFixe) {
  const n = Buffer.from(nonceFixe || nonce12(), 'utf8');
  const c = crypto.createCipheriv('aes-128-gcm', Buffer.from(secret, 'utf8'), n);
  const ct = Buffer.concat([c.update(texte, 'utf8'), c.final(), c.getAuthTag()]);
  return n.toString('base64') + ct.toString('base64');
}
function dechiffrer(b64, secret) {
  const d = Buffer.from(b64, 'base64');
  const n = d.slice(0, 12), tag = d.slice(-16), ct = d.slice(12, -16);
  const c = crypto.createDecipheriv('aes-128-gcm', Buffer.from(secret, 'utf8'), n);
  c.setAuthTag(tag);
  return Buffer.concat([c.update(ct), c.final()]).toString('utf8');
}
function signer(hashKey, queryEnc, bodyEnc, headers) {
  let s = ['X-appKey', 'X-requestId', 'X-sid', 'X-time', 'X-token']
    .filter(k => headers[k]).map(k => k + '=' + headers[k]).join('||');
  s += (queryEnc || '') + (bodyEnc || '');
  return crypto.createHmac('sha256', Buffer.from(hashKey, 'utf8')).update(s, 'utf8').digest('hex');
}

// ---- Client connecté ----
// jeton = { endpoint, access_token, refresh_token, expire (ms), uid }
// surNouveauJeton(jeton) est appelé quand le jeton est renouvelé (pour l'enregistrer).
function client(jeton, surNouveauJeton) {
  let renouvelle = null;

  async function appel(methode, chemin, params, corps, sansRenouveler) {
    if (!sansRenouveler) await renouvelerSiBesoin();
    const rid = uuid4();
    // MD5 imposé par le protocole Tuya (dérivation de clé du SDK officiel), pas un choix de notre part
    const hashKey = crypto.createHash('md5').update(rid + jeton.refresh_token, 'utf8').digest('hex'); // NOSONAR : MD5 exigé par Tuya
    const secret = secretDe(rid, hashKey);
    let queryEnc = '', bodyEnc = '', url = sansBarreFinale(jeton.endpoint) + chemin;
    if (params && Object.keys(params).length) {
      queryEnc = chiffrer(JSON.stringify(params), secret);
      url += '?encdata=' + encodeURIComponent(queryEnc);
    }
    let envoi;
    if (corps && Object.keys(corps).length) { bodyEnc = chiffrer(JSON.stringify(corps), secret); envoi = { encdata: bodyEnc }; }
    const headers = { 'X-appKey': CLIENT_ID, 'X-requestId': rid, 'X-sid': '', 'X-time': String(Date.now()) };
    if (jeton.access_token) headers['X-token'] = jeton.access_token;
    headers['X-sign'] = signer(hashKey, queryEnc, bodyEnc, headers);
    const r = await requete(methode, url, envoi, headers);
    if (!r.success) {
      const e = new Error(r.msg || ('Erreur Smart Life ' + r.code));
      e.code = r.code; throw e;
    }
    if (r.result && typeof r.result === 'string') {
      const t = dechiffrer(r.result, secret);
      try { r.result = JSON.parse(t); } catch (e) { r.result = t; }
    }
    return r;
  }

  async function renouvelerSiBesoin() {
    if (jeton.expire - 60000 > Date.now()) return;
    if (renouvelle) return renouvelle;
    renouvelle = (async () => {
      try {
        const r = await appel('GET', '/v1.0/m/token/' + jeton.refresh_token, null, null, true);
        const x = r.result || {};
        jeton = Object.assign({}, jeton, {
          access_token: x.accessToken, refresh_token: x.refreshToken, uid: x.uid || jeton.uid,
          expire: (r.t || Date.now()) + (x.expireTime || 7200) * 1000,
        });
        if (surNouveauJeton) surNouveauJeton(jeton);
      } finally { renouvelle = null; }
    })();
    return renouvelle;
  }

  return {
    maisons: async () => (await appel('GET', '/v1.0/m/life/users/homes')).result || [],
    appareils: async maisonId => (await appel('GET', '/v1.0/m/life/ha/home/devices', { homeId: String(maisonId) })).result || [],
    details: async ids => (await appel('GET', '/v1.0/m/life/ha/devices/detail', { devIds: ids.join(',') })).result || [],
    commander: (id, commandes) => appel('POST', '/v1.1/m/thing/' + id + '/commands', null, { commands: commandes }),
    oublier: terminalId => appel('POST', '/v1.0/m/token/terminal/expire', null, { accessToken: jeton.access_token, terminalId }),
  };
}

module.exports = { demanderQr, resultatQr, texteQr, client, _test: { chiffrer, dechiffrer, signer, secretDe } };
