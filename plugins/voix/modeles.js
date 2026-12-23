// Fichiers pour reconnaître « Hey Jarvis », téléchargés une seule fois dans voix-modeles/ (environ 25 Mo).
// - openWakeWord (github.com/dscripka/openWakeWord) : les modèles « hey jarvis » et la détection de parole ;
// - onnxruntime-web : ce qui fait rouler les modèles dans Node, sans rien installer sur le serveur.
// Chaque fichier est vérifié avec son empreinte : un téléchargement brisé ou modifié est refusé.
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');
const { execFile } = require('child_process');
const commande = require('../../outils/commande');

const DOSSIER = path.join(__dirname, '..', '..', 'voix-modeles');
const OWW = 'https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/';
const ORT = {
  url: 'https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.19.2.tgz',
  algo: 'sha512', empreinte: 'r0ok6KpTUXR4WA+rHvUiZn7JoH02e8iS7XE1p5bXk7q3E0UaRFfYvpMNUHqEPiTBMuIssfBxDCQjUihV8dDFPg==',
  fichiers: ['ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'],
};
const MODELES = {
  'melspectrogram.onnx': 'ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f',
  'embedding_model.onnx': '70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f',
  'hey_jarvis_v0.1.onnx': '94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb',
  'silero_vad.onnx': 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28',
};

function telecharger(url, sauts) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 60000, headers: { 'User-Agent': 'panneau' } }, r => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
        r.resume();
        if (!sauts) return reject(new Error('Trop de redirections'));
        return resolve(telecharger(new URL(r.headers.location, url).href, sauts - 1));
      }
      if (r.statusCode !== 200) { r.resume(); return reject(new Error('Téléchargement refusé (' + r.statusCode + ')')); }
      const morceaux = [];
      r.on('data', c => morceaux.push(c));
      r.on('end', () => (r.complete ? resolve(Buffer.concat(morceaux)) : reject(new Error('Téléchargement coupé'))));
      r.on('error', reject);
    });
    req.on('error', reject).on('timeout', () => req.destroy(new Error('Téléchargement trop lent')));
  });
}

async function prendre(url, algo, attendue, format) {
  const data = await telecharger(url, 5);
  if (crypto.createHash(algo).update(data).digest(format) !== attendue) throw new Error('Fichier abîmé : ' + path.basename(url));
  return data;
}

// Écrit à côté puis renomme : une coupure ne laisse pas de fichier à moitié écrit
function ecrire(nom, data) {
  const f = path.join(DOSSIER, nom);
  fs.writeFileSync(f + '.tmp', data);
  fs.renameSync(f + '.tmp', f);
}

const present = nom => fs.existsSync(path.join(DOSSIER, nom));

async function moteur() {
  if (ORT.fichiers.every(present)) return;
  const archive = path.join(DOSSIER, 'ort.tgz'), tmp = path.join(DOSSIER, 'ort');
  fs.writeFileSync(archive, await prendre(ORT.url, ORT.algo, ORT.empreinte, 'base64'));
  fs.mkdirSync(tmp, { recursive: true });
  await new Promise((resolve, reject) => {
    execFile(commande('tar'), ['-xzf', archive, '-C', tmp].concat(ORT.fichiers.map(f => 'package/dist/' + f)), e => (e ? reject(e) : resolve()));
  });
  for (const f of ORT.fichiers) {
    fs.renameSync(path.join(tmp, 'package', 'dist', f), path.join(DOSSIER, f));
  }
  ['package/dist', 'package', ''].forEach(d => fs.rmdirSync(path.join(tmp, d)));
  fs.unlinkSync(archive);
}

async function preparer() {
  fs.mkdirSync(DOSSIER, { recursive: true });
  for (const nom of Object.keys(MODELES)) {
    if (!present(nom)) ecrire(nom, await prendre(OWW + nom, 'sha256', MODELES[nom], 'hex'));
  }
  await moteur();
  return DOSSIER;
}

module.exports = { preparer, prendre };
