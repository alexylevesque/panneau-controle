// Déménage le panneau de la tablette vers un serveur (ex. la Z200).
// À lancer dans Termux, sur la tablette :   node migrer.js 192.168.2.99 CODE
// (le CODE est affiché à la fin de serveur/installer.sh sur le serveur)
// Envoie les réglages, clés et conversations. Ensuite, la page du panneau (dans Fully Kiosk) voit demenage.json
// et se rebranche toute seule sur le serveur.
// Gardé compatible avec Node 13 (Termux sur Android 6).
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const adresse = (process.argv[2] || '').replace(/^https?:\/\//, '').split('/')[0];
const code = process.argv[3] || '';
if (!adresse || !code) { console.log('Utilisation : node migrer.js ADRESSE-DU-SERVEUR CODE'); process.exit(1); }
const hote = adresse.split(':')[0], port = +(adresse.split(':')[1] || 8080);

const PAS = ['package.json', 'config.example.json', 'demenage.json', 'serveur.json', 'photos.json', 'version.json', 'package-lock.json'];
const DOSSIERS = ['public/contacts', 'public/pochettes', 'public/affiches', 'paroles'];
let fichiers = fs.readdirSync(ROOT).filter(function (f) { return /^[\w.-]+\.(json|pem)$/.test(f) && PAS.indexOf(f) === -1 && fs.statSync(path.join(ROOT, f)).isFile(); });
DOSSIERS.forEach(function (d) {
  let l = [];
  try { l = fs.readdirSync(path.join(ROOT, d)); } catch (e) {}
  l.forEach(function (f) { if (f.charAt(0) !== '.' && fs.statSync(path.join(ROOT, d, f)).isFile()) fichiers.push(d + '/' + f); });
});

function poster(action, corps) {
  return new Promise(function (resolve, reject) {
    const data = JSON.stringify(corps);
    const req = http.request({ hostname: hote, port: port, method: 'POST', path: '/api/systeme/action/' + action, timeout: 60000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, function (res) {
      let d = '';
      res.on('data', function (c) { d += c; });
      res.on('end', function () {
        let j = null; try { j = JSON.parse(d); } catch (e) {}
        if (j && j.ok) resolve(j.result); else reject(new Error((j && j.error) || ('HTTP ' + res.statusCode)));
      });
    });
    req.on('timeout', function () { req.destroy(new Error('Le serveur ne répond pas')); });
    req.on('error', reject);
    req.end(data);
  });
}

(async function () {
  console.log('Envoi de ' + fichiers.length + ' fichiers vers ' + hote + ':' + port + '…');
  let ok = 0;
  for (let i = 0; i < fichiers.length; i++) {
    const f = fichiers[i];
    try {
      await poster('importer', { code: code, nom: f, b64: fs.readFileSync(path.join(ROOT, f)).toString('base64') });
      ok++;
      if (f.indexOf('/') === -1) console.log('  ✓ ' + f);
    } catch (e) {
      console.log('  ✗ ' + f + ' : ' + e.message);
      if (/code|Pas de déménagement|ne répond pas|ECONN|EHOST/.test(e.message)) process.exit(1);
    }
  }
  console.log('  (' + ok + ' fichiers envoyés en tout)');
  await poster('importerFin', { code: code });
  fs.writeFileSync(path.join(ROOT, 'demenage.json'), JSON.stringify({ adresse: 'http://' + hote + ':' + port }, null, 2)); // NOSONAR : serveur du réseau local, en http
  console.log('\n✔ Déménagement fini! Le serveur redémarre avec tes données.');
  console.log('Dans moins d\'une minute, Fully Kiosk va ouvrir le panneau depuis http://' + hote + ':' + port + ' tout seul.\n');
})().catch(function (e) { console.log('\n✗ ' + e.message); process.exit(1); });
