// Commande vocale « Hey Jarvis »
// 1. L'appli Pont iPhone (sur la tablette) envoie le son du micro ici, sans arrêt : POST /f/voix/micro?source=tablette
//    (16 kHz, 16 bits, mono). N'importe quel autre appareil pourra faire pareil avec un autre nom de source.
// 2. « Hey Jarvis » est reconnu ici, sur le serveur (ecouteur.js, dans un worker). Rien ne sort de la maison avant.
// 3. La phrase qui suit part à Gemini avec l'état du panneau (jarvis.js), qui choisit quoi faire et quoi répondre.
// 4. La page de l'appareil qui a parlé reçoit la suite (« attendre ») : bulle, réponse à voix haute, changement de page.
// Réglages gardés dans voix.json : { actif, sensibilite }.
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const modeles = require('./modeles');
const creerJarvis = require('./jarvis');

const FICHIER = path.join(__dirname, '..', '..', 'voix.json');
const SEUILS = { basse: 0.6, normale: 0.3, haute: 0.12 };
const TABLETTE = 'tablette';
const REESSAI = 60000, ATTENTE_MAX = 25000, PAR_MINUTE = 10;

module.exports = () => {
  let reg = { actif: true, sensibilite: 'normale' };
  try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) { /* premier démarrage */ }
  if (!SEUILS[reg.sensibilite]) reg.sensibilite = 'normale';
  const noter = e => console.error('[voix] ' + e.message);
  const sauver = () => fs.writeFileSync(FICHIER, JSON.stringify(reg));

  const pont = { etat: '', vu: 0, version: '', flux: false };
  const micros = {};              // source -> { vu, db, score, meilleur, meilleurA }
  const etatsEnCours = {};        // source -> état du panneau, lu pendant que la personne parle
  let worker = null, pret = false, lancement = false, erreur = '', dernier = null, demandes = [];

  // ---- Événements pour les pages ----
  let n = Date.now(), attentes = [];   // part de l'heure : jamais plus petit qu'avant un redémarrage
  const evenements = [];
  function evenement(source, e) {
    evenements.push(Object.assign({ n: ++n, source, quand: Date.now() }, e));
    while (evenements.length > 20) evenements.shift();
    attentes.splice(0).forEach(f => f());
  }

  // ---- Oreille : téléchargée la première fois qu'un micro se branche ----
  async function demarrerOreille() {
    if (worker || lancement) return;
    lancement = true;
    try {
      const dossier = await modeles.preparer();
      const w = new Worker(path.join(__dirname, 'travailleur.js'), { workerData: { dossier, seuil: SEUILS[reg.sensibilite] } });
      worker = w;
      w.on('message', recevoir);
      w.on('error', e => { erreur = e.message; });
      w.on('exit', () => { worker = null; pret = false; setTimeout(() => { lancement = false; }, REESSAI); });
    } catch (e) {
      erreur = 'Installation de l\'oreille impossible : ' + e.message;
      console.error('[voix] ' + erreur);
      setTimeout(() => { lancement = false; }, REESSAI);
    }
  }

  function recevoir(m) {
    if (m.type === 'pret') { pret = true; erreur = ''; return; }
    if (m.type === 'erreur') { erreur = m.message; console.error('[voix] ' + m.message); return; }
    if (m.type === 'niveau') { noterNiveau(m); return; }
    if (!reg.actif) return;
    if (m.type === 'eveil') {
      etatsEnCours[m.source] = jarvis.lireEtats();
      evenement(m.source, { type: 'ecoute' });
    } else if (m.type === 'rien') evenement(m.source, { type: 'rien' });
    else if (m.type === 'phrase') traiter(m.source, { son: Buffer.from(m.son) }).catch(noter);
  }

  function noterNiveau(m) {
    const x = micros[m.source];
    if (!x) return;
    x.db = m.db;
    // Le meilleur score des 15 dernières secondes, pour voir dans les Réglages si « Hey Jarvis » passe bien
    if (m.score >= (x.meilleur || 0) || Date.now() - x.meilleurA > 15000) { x.meilleur = m.score; x.meilleurA = Date.now(); }
  }

  const jarvis = creerJarvis(e => evenement(jarvis.source, Object.assign({ type: 'ecran' }, e)));

  // Pendant que Jarvis parle, le micro l'entend aussi : on ignore « Hey Jarvis » le temps de la réponse
  function repondre(source, r) {
    if (worker && r.reponse) worker.postMessage({ type: 'repos', source, ms: 1500 + r.reponse.length * 75 });
    evenement(source, Object.assign({ type: 'reponse' }, r));
  }

  async function traiter(source, phrase) {
    const etats = etatsEnCours[source];
    delete etatsEnCours[source];
    demandes = demandes.filter(t => Date.now() - t < 60000);
    if (demandes.length >= PAR_MINUTE) return evenement(source, { type: 'rien' });   // la télé qui répète « Jarvis » ne vide pas la limite gratuite
    demandes.push(Date.now());
    evenement(source, { type: 'reflechit' });
    jarvis.source = source;
    try {
      const r = await jarvis.repondre(phrase, etats);
      if (!r) return evenement(source, { type: 'rien' });
      dernier = Object.assign({ quand: Date.now() }, r);
      repondre(source, r);
    } catch (e) {
      repondre(source, { reponse: e.message, entendu: '', probleme: true });
    }
  }

  // ---- Son d'un micro, en continu ----
  function micro(req, res, source) {
    if (!reg.actif) { res.writeHead(409); res.end(); return; }
    const moi = micros[source] = { vu: Date.now(), db: null, score: 0, meilleur: 0, meilleurA: 0 };
    demarrerOreille().catch(noter);
    const verif = setInterval(() => { if (!reg.actif || micros[source] !== moi || Date.now() - moi.vu > 10000) req.destroy(); }, 1000);
    req.on('data', son => { moi.vu = Date.now(); if (pret && worker) worker.postMessage({ type: 'son', source, son: Uint8Array.from(son) }); });
    const fin = () => {
      clearInterval(verif);
      if (micros[source] !== moi) return;
      delete micros[source];
      if (worker) worker.postMessage({ type: 'fin', source });
    };
    req.on('close', fin); req.on('error', fin);
    req.on('end', () => { if (!res.writableEnded) { res.writeHead(200); res.end(); } });
  }

  function etatTexte() {
    if (!reg.actif) return 'Fermée';
    const m = micros[TABLETTE];
    if (m) return pret ? 'J\'écoute « Hey Jarvis »' : erreur || 'Installation de l\'oreille de Jarvis (une seule fois, environ 1 minute)…';
    if (Date.now() - pont.vu > 20000) return 'Pont iPhone ne répond pas : ouvre-le sur la tablette';
    return pont.flux ? pont.etat || 'Le micro se prépare…' : 'Mets Pont iPhone à jour (version 3.7) sur la tablette';
  }

  return {
    name: 'Commande vocale',
    icon: '🎙️',
    actions: {
      // Pont iPhone donne des nouvelles aux 5 secondes ; la réponse lui dit s'il doit envoyer le son.
      // Les versions avant 3.7 (« Hé iPad », tout dans la tablette) n'ont pas « flux » : on leur dit d'arrêter.
      entendu: { label: 'Nouvelles du micro', run: async (p) => {
        pont.vu = Date.now(); pont.flux = p.flux === true;
        pont.etat = String(p.etat || '').slice(0, 200);
        pont.version = String(p.version || '').slice(0, 20);
        return { actif: reg.actif && pont.flux };
      } },
      // Pour parler à Jarvis en écrivant (Réglages > Tablette)
      essai: { label: 'Écrire à Jarvis', run: async ({ texte, source }) => {
        texte = String(texte || '').trim().slice(0, 500);
        if (!texte) throw new Error('Écris une phrase');
        traiter(String(source || TABLETTE).slice(0, 40), { texte }).catch(noter);
        return 'OK';
      } },
      // La page attend ici le prochain événement (jusqu'à 25 s) : la bulle apparaît tout de suite, sans redemander sans arrêt
      attendre: { label: 'Prochain événement', run: async ({ depuis }) => {
        depuis = Number(depuis);
        if (!Number.isInteger(depuis) || depuis > n) return { n, evenements: [] };   // page neuve
        if (depuis === n) {
          await new Promise(r => {
            const t = setTimeout(() => { attentes = attentes.filter(f => f !== suite); r(); }, ATTENTE_MAX);
            const suite = () => { clearTimeout(t); r(); };
            attentes.push(suite);
          });
        }
        return { n, evenements: evenements.filter(e => e.n > depuis) };
      } },
      reglages: { label: 'Réglages', run: async (p) => {
        if (typeof p.actif === 'boolean') reg.actif = p.actif;
        if (SEUILS[p.sensibilite]) reg.sensibilite = p.sensibilite;
        sauver();
        if (worker) worker.postMessage({ type: 'seuil', seuil: SEUILS[reg.sensibilite] });
        return reg;
      } },
    },
    fichier(req, res, url) {
      const source = String(url.searchParams.get('source') || '').replace(/[^\w-]/g, '').slice(0, 40);
      if (url.pathname !== '/f/voix/micro' || req.method !== 'POST' || !source) { res.writeHead(404); res.end(); return; }
      micro(req, res, source);
    },
    async status() {
      const m = micros[TABLETTE];
      return { actif: reg.actif, sensibilite: reg.sensibilite, etat: etatTexte(), version: pont.version,
        cle: !!(global.panneauGeminiPret && global.panneauGeminiPret()), dernier,
        micro: m && pret ? { db: m.db, score: Math.round((m.meilleur || 0) * 100), seuil: Math.round(SEUILS[reg.sensibilite] * 100) } : null };
    },
  };
};
