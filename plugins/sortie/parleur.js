// Roule à part du panneau : transforme un texte français en son (WAV). La voix reste en mémoire pour répondre vite.
const path = require('path');

const dossier = process.argv[2];
const AVANT = 0.35;   // un peu de silence au début : le haut-parleur se réveille et mange les premières syllabes

const moteur = require(path.join(dossier, 'moteur', 'sherpa-onnx.node'));
const voix = path.join(dossier, 'voix');
const handle = moteur.createOfflineTts({
  model: { vits: { model: path.join(voix, 'fr_FR-siwis-medium.onnx'), tokens: path.join(voix, 'tokens.txt'), dataDir: path.join(voix, 'espeak-ng-data') },
    numThreads: 2, provider: 'cpu', debug: 0 },
  maxNumSentences: 1,
});

function wav(samples, hz) {
  const vide = Math.round(AVANT * hz), n = vide + samples.length;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(hz, 24); b.writeUInt32LE(hz * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  // La voix sort assez basse : on la monte sans jamais la faire saturer
  let max = 0.01;
  for (const v of samples) max = Math.max(max, Math.abs(v));
  const gain = 0.9 / max;
  samples.forEach((v, i) => b.writeInt16LE(Math.round(v * gain * 32767), 44 + (vide + i) * 2));
  return { son: b, duree: n / hz };
}

process.on('message', m => {
  try {
    const r = moteur.offlineTtsGenerate(handle, { text: m.texte, sid: 0, speed: 1, enableExternalBuffer: false });
    process.send(Object.assign({ id: m.id }, wav(r.samples, r.sampleRate)));
  } catch (e) { process.send({ id: m.id, erreur: e.message }); }
});
process.on('disconnect', () => process.exit(0));   // le panneau s'est arrêté
process.send({ pret: true });
