// Surveillance IA des impressions : Gemini regarde une image de la caméra et dit si l'impression a raté
// (« spaghetti », pièce décollée, blob de plastique sur la buse…). Utilise la clé Gemini de la section IA (ia.json).
const fs = require('fs');
const path = require('path');
const https = require('https');

const IA = path.join(__dirname, '..', '..', 'ia.json');
const [HOTE, PORT] = (process.env.IA_HOTE || 'generativelanguage.googleapis.com:443').split(':');   // IA_HOTE : pour les tests seulement

const CONSIGNE = 'You are watching the chamber camera of a Bambu Lab P1S 3D printer while it prints. ' +
  'Decide if the print has FAILED. Failure signs: "spaghetti" (loose tangled strands of filament in the air or around the part), ' +
  'the part detached or knocked over on the build plate, a big blob of plastic stuck around the nozzle, the nozzle printing in the air with nothing under it. ' +
  'NOT failures: normal supports, brim, purge line, a prime/wipe tower, the purge chute at the back, a small thin string, an empty plate at the very start, ' +
  'reflections, motion blur, the toolhead hiding the part. If the image is too dark or blurry to judge, answer "incertain". ' +
  'Only answer "echec" when you clearly see a failure. Write "raison" in simple Quebec French, one short sentence (max 15 words).';

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    etat: { type: 'STRING', enum: ['ok', 'echec', 'incertain'] },
    confiance: { type: 'INTEGER', description: '0 to 100' },
    raison: { type: 'STRING' },
  },
  required: ['etat', 'confiance', 'raison'],
};

function cle() { try { return JSON.parse(fs.readFileSync(IA, 'utf8')).cle || ''; } catch (e) { return ''; } }

function requete(methode, chemin, k, corps) {
  return new Promise((resolve, reject) => {
    const data = corps ? Buffer.from(JSON.stringify(corps)) : null;
    const req = https.request({ host: HOTE, port: +PORT || 443, method: methode, path: chemin, timeout: 60000,
      headers: Object.assign({ 'x-goog-api-key': k, 'User-Agent': 'panneau' }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) }, r => {
      let d = ''; r.setEncoding('utf8'); r.on('data', c => (d += c));
      r.on('end', () => {
        let j = null; try { j = JSON.parse(d); } catch (e) {}
        if (r.statusCode >= 200 && r.statusCode < 300 && j) return resolve(j);
        const e = new Error((j && j.error && j.error.message) || ('Erreur ' + r.statusCode)); e.code = r.statusCode; reject(e);
      });
    });
    req.on('error', reject).on('timeout', () => req.destroy(new Error('Gemini ne répond pas')));
    if (data) req.write(data);
    req.end();
  });
}

// Deux modèles : un « lite » (gros quota gratuit) qui regarde souvent, et le meilleur « flash » qui confirme avant de mettre en pause
let modeles = null, modelesA = 0;
async function choisir(k) {
  if (modeles && Date.now() - modelesA < 6 * 3600e3) return modeles;
  let lite = [], flash = [];
  try {
    const j = await requete('GET', '/v1beta/models?pageSize=200', k);
    (j.models || []).forEach(m => {
      if ((m.supportedGenerationMethods || []).indexOf('generateContent') < 0) return;
      const n = String(m.name || '').replace(/^models\//, '');
      const x = n.match(/^gemini-(\d+(?:\.\d+)?)-flash(-lite)?$/);
      if (x) (x[2] ? lite : flash).push({ n, v: parseFloat(x[1]) });
    });
  } catch (e) { if (e.code === 400 || e.code === 401 || e.code === 403) throw e; }
  const tri = l => l.sort((a, b) => b.v - a.v).map(x => x.n);
  lite = tri(lite); flash = tri(flash);
  modeles = {
    rapide: lite.concat(flash).concat(['gemini-flash-lite-latest', 'gemini-flash-latest']),
    precis: flash.concat(lite).concat(['gemini-flash-latest', 'gemini-flash-lite-latest']),
  };
  modelesA = Date.now();
  return modeles;
}

// Retourne { etat: 'ok'|'echec'|'incertain', confiance, raison, modele }
async function analyser(jpeg, precis) {
  const k = cle();
  if (!k) { const e = new Error('Ajoute ta clé Gemini dans la section IA'); e.code = 'CLE'; throw e; }
  const liste = (await choisir(k))[precis ? 'precis' : 'rapide'];
  const vus = {}; let derniere;
  for (const m of liste) {
    if (vus[m]) continue; vus[m] = 1;
    if (Object.keys(vus).length > 3) break;
    const corps = {
      systemInstruction: { parts: [{ text: CONSIGNE }] },
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } }, { text: 'Has this print failed?' }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0 },
    };
    try {
      const j = await requete('POST', '/v1beta/models/' + encodeURIComponent(m) + ':generateContent', k, corps);
      const c = (j.candidates || [])[0];
      const txt = c && c.content ? (c.content.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('') : '';
      const r = JSON.parse(txt);
      if (['ok', 'echec', 'incertain'].indexOf(r.etat) < 0) throw new Error('Réponse illisible');
      return { etat: r.etat, confiance: Math.max(0, Math.min(100, +r.confiance || 0)), raison: String(r.raison || '').slice(0, 160), modele: m };
    } catch (e) {
      derniere = e;
      if (e.code === 401 || e.code === 403 || /API key/i.test(e.message)) break;   // clé refusée : inutile d'essayer les autres
    }
  }
  throw derniere || new Error('Gemini n\'a rien répondu');
}

module.exports = { analyser };
