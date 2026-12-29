// Envoie une notification Pushover sur l'iPhone, avec les clés de pushover.json (Appareils les configure).
// Répond true si c'est envoyé, false si Pushover n'est pas configuré, et lance une erreur si l'envoi rate.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const qs = require('node:querystring');

const FICHIER = path.join(__dirname, '..', 'pushover.json');

function pushover(title, message) {
  let po = {};
  try { po = JSON.parse(fs.readFileSync(FICHIER, 'utf8')); } catch (e) { /* pas encore configuré */ }
  if (!po.user || !po.token) return Promise.resolve(false);
  const corps = qs.stringify({ token: po.token, user: po.user, title, message });
  return new Promise((resolve, reject) => {
    const req = https.request({ host: 'api.pushover.net', path: '/1/messages.json', method: 'POST', timeout: 10000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(corps) } }, res => {
      res.resume();
      if (res.statusCode === 200) resolve(true);
      else reject(new Error('Pushover a répondu ' + res.statusCode));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Pushover ne répond pas')));
    req.end(corps);
  });
}

module.exports = pushover;
