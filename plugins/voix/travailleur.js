// Roule à part du serveur (worker) pour ne jamais ralentir le panneau : un écouteur par micro branché.
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const Ecouteur = require('./ecouteur');
const Voix = require('./voix');

const RETARD_MAX = 50;   // morceaux en attente : au-delà, l'ordi ne suit pas, on saute du son

async function demarrer() {
  const ort = require(path.join(workerData.dossier, 'ort.wasm.min.js'));
  ort.env.wasm.numThreads = 1;
  const charger = nom => ort.InferenceSession.create(fs.readFileSync(path.join(workerData.dossier, nom)), { logSeverityLevel: 3 });
  const moteur = {
    ort,
    mel: await charger('melspectrogram.onnx'),
    empreinte: await charger('embedding_model.onnx'),
    jarvis: await charger('hey_jarvis_v0.1.onnx'),
    parole: await charger('silero_vad.onnx'),
  };
  const micros = {};
  let voix = new Voix(workerData.modeles, workerData.refus);
  let avecJarvis = workerData.jarvis;
  let seuil = workerData.seuil, file = Promise.resolve(), attente = 0;

  function micro(source) {
    if (!micros[source]) micros[source] = new Ecouteur(moteur, e => parentPort.postMessage(Object.assign({ source }, e)));
    micros[source].seuil = seuil;
    micros[source].voix = voix;
    micros[source].jarvis = avecJarvis;
    return micros[source];
  }

  parentPort.on('message', m => {
    if (m.type === 'seuil') { seuil = m.seuil; return; }
    if (m.type === 'voix') { voix = new Voix(m.modeles, m.refus); avecJarvis = m.jarvis; return; }
    if (m.type === 'apprendre') { micro(m.source).apprendre(m.quoi); return; }
    if (m.type === 'repos') {
      if (micros[m.source]) micros[m.source].taire(m.ms);
      return;
    }
    if (m.type === 'suite') {
      if (micros[m.source]) micros[m.source].suite = m.oui;
      return;
    }
    if (m.type === 'fin') { delete micros[m.source]; return; }
    if (attente > RETARD_MAX) return;
    attente++;
    file = file.then(() => micro(m.source).ajouter(Buffer.from(m.son)))
      .catch(e => parentPort.postMessage({ type: 'erreur', message: e.message }))
      .then(() => { attente--; });
  });
  parentPort.postMessage({ type: 'pret' });
}

demarrer().catch(e => { parentPort.postMessage({ type: 'erreur', message: e.message }); process.exit(1); });
