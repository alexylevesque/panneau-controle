// Commande vocale « Hey Pablo »
// 1. L'appli Pont iPhone (sur la tablette) envoie le son du micro ici, sans arrêt : POST /f/voix/micro?source=tablette
//    (16 kHz, 16 bits, mono). N'importe quel autre appareil pourra faire pareil avec un autre nom de source.
// 2. « Hey Pablo » est reconnu ici, sur le serveur (ecouteur.js, dans un worker). Rien ne sort de la maison avant.
// 3. La phrase qui suit part à Gemini avec l'état du panneau (jarvis.js), qui choisit quoi faire et quoi répondre.
// 4. La page de l'appareil qui a parlé reçoit la suite (« attendre ») : bulle, changement de page.
//    La réponse part d'ici au Google Home, même si la page dort ; sans Google Home, c'est la page qui la dit.
// Réglages gardés dans voix.json : { actif, sensibilite, modeles, refus, mot, baisses }. « modeles » : la voix apprise (voix.js), jamais du son.
// « refus » : pareil, pour ce qui ne doit pas le réveiller (« Hey » tout seul, faux réveils).
// « mot » : ce qui le réveille. « jarvis » au départ (il marche sans apprentissage), « pablo » dès que « Hey Pablo » est appris.
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const modeles = require('./modeles');
const creerJarvis = require('./jarvis');
const memoire = require('./memoire');
const Voix = require('./voix');
const creerCalme = require('./calme');

const FICHIER = path.join(__dirname, '..', '..', 'voix.json');
const SEUILS = { basse: 0.6, normale: 0.3, haute: 0.12 };
const TABLETTE = 'tablette';
const REESSAI = 60000, ATTENTE_MAX = 25000, PAR_MINUTE = 10, ATTENTE_SORTIE = 15000;
const APRES_PAROLE = 600;        // ms : l'écho de la pièce, après la voix de Pablo
const VERSION = 2;                // façon de reconnaître « Hey Pablo »
const EXEMPLES = 5, HEYS = 3, REFUS_MAX = 10, AUTO_MAX = 10, APPRENTISSAGE_MAX = 90000;

module.exports = () => {
  let reg = { actif: true, sensibilite: 'normale', modeles: [], mot: 'jarvis' };
  try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) { /* premier démarrage */ }
  if (!reg.refus) {                // avant : un « Hey » tout seul pouvait être appris par erreur, on repart des exemples dits exprès
    reg.refus = [];
    if (reg.mot === 'pablo') reg.modeles = reg.modeles.filter(m => !m.auto);
  }
  // Les exemples appris par erreur (du silence, un autre mot, « Hey » tout seul) sont oubliés
  if (reg.mot === 'pablo') {
    const tri = Voix.trier(reg.modeles.filter(m => !m.auto).map(m => m.v));
    reg.modeles = reg.modeles.filter(m => m.auto || tri.bons.includes(m.v));
    reg.refus = tri.heys.map(v => ({ v })).concat(reg.refus);
  }
  // Avant, une phrase quelconque pouvait le réveiller puis être apprise : on repart une fois des exemples dits exprès
  if (reg.version !== VERSION) {
    reg.version = VERSION;
    reg.modeles = reg.modeles.filter(m => !m.auto);
    reg.refus = reg.refus.filter(m => !m.auto);
  }
  const expres = () => reg.modeles.filter(m => !m.auto).map(m => m.v);
  reg.modeles = reg.modeles.filter(m => !m.auto || Voix.fiable(m.v, expres()));
  if (!SEUILS[reg.sensibilite]) reg.sensibilite = 'normale';
  const noter = e => console.error('[voix] ' + e.message);
  const sauver = () => fs.writeFileSync(FICHIER, JSON.stringify(reg));

  const pont = { etat: '', vu: 0, version: '', flux: false };
  const reveils = [];             // les 20 derniers réveils, et ce qu'ils ont donné : pour comprendre un faux réveil
  const refuses = { nombre: 0, dernier: null };   // ressemblait à « Hey Pablo », mais personne ne parlait
  function noterReveil(m) {
    reveils.push({ quand: new Date().toLocaleString('fr-CA'), score: Math.round(m.score * 100), voix: Math.round(m.voix), db: m.db, suite: '', entendu: '' });
    if (reveils.length > 20) reveils.shift();
  }
  function noterSuite(suite, entendu) { if (reveils.length) Object.assign(reveils[reveils.length - 1], { suite, entendu: entendu || '' }); }
  const micros = {};              // source -> { vu, db, score, meilleur, meilleurA }
  const etatsEnCours = {};        // source -> état du panneau, lu pendant que la personne parle
  let worker = null, pret = false, lancement = false, erreur = '', dernier = null, demandes = [];

  // ---- La voix de la maison : 5 exemples dits exprès, plus ceux que Pablo a bien compris (les 10 derniers) ----
  let cours = null;               // apprentissage en cours : { source, exemples, heys, minuterie }
  const avecJarvis = () => reg.mot !== 'pablo';
  const nom = () => (avecJarvis() ? 'Hey Jarvis' : 'Hey Pablo');
  const vecteurs = () => reg.modeles.map(m => m.v);
  const refus = () => reg.refus.map(m => m.v);
  function garderVoix(liste) {
    reg.modeles = liste;
    sauver();
    if (worker) worker.postMessage({ type: 'voix', modeles: vecteurs(), refus: refus(), jarvis: avecJarvis() });
  }
  const arrondir = v => v.map(x => Math.round(x * 1000) / 1000);
  function apprendreTout(modele) {
    if (!Voix.fiable(modele, expres())) return;
    const auto = reg.modeles.filter(m => m.auto).concat([{ auto: true, v: arrondir(modele) }]).slice(-AUTO_MAX);
    garderVoix(reg.modeles.filter(m => !m.auto).concat(auto));
  }
  // Un faux réveil, d'après l'IA : on évite de se réveiller encore pour ça
  function refuser(modele) {
    const auto = reg.refus.filter(m => m.auto).concat([{ auto: true, v: arrondir(modele) }]).slice(-REFUS_MAX);
    reg.refus = reg.refus.filter(m => !m.auto).concat(auto);
    garderVoix(reg.modeles);
  }
  function resteApprendre() {
    if (!cours) return 0;
    return cours.heys ? HEYS - cours.heys.length : EXEMPLES - cours.exemples.length;
  }
  function finApprentissage() {
    if (!cours) return;
    clearTimeout(cours.minuterie);
    if (worker) worker.postMessage({ type: 'apprendre', source: cours.source, quoi: '' });
    cours = null;
  }
  function motAppris(m) {
    if (!cours || cours.source !== m.source) return;
    const v = { v: arrondir(m.modele) };
    if (cours.heys) {
      cours.heys.push(v);
      if (cours.heys.length < HEYS) return evenement(m.source, { type: 'apprend', hey: true, reste: HEYS - cours.heys.length });
      reg.refus = cours.heys;
      garderVoix(reg.modeles);
      finApprentissage();
      return evenement(m.source, { type: 'reponse', reponse: 'C\'est bon, appelle-moi Pablo.', entendu: '' });
    }
    cours.exemples.push(v);
    // Un exemple différent des autres (« Hey… » coupé par une pause) est à redire, une seule fois
    if (cours.exemples.length === EXEMPLES && !cours.repris) {
      const { bons } = Voix.trier(cours.exemples.map(x => x.v));
      cours.exemples = cours.exemples.filter(x => bons.includes(x.v));
      cours.repris = true;
    }
    const n = cours.exemples.length;
    if (n < EXEMPLES) return evenement(m.source, { type: 'apprend', reste: EXEMPLES - n });
    reg.mot = 'pablo';             // les exemples de l'ancien mot sont remplacés
    reg.refus = [];
    garderVoix(cours.exemples);    // déjà utilisable, même si la personne s'arrête avant les « Hey »
    cours.heys = [];
    worker.postMessage({ type: 'apprendre', source: m.source, quoi: 'hey' });
    evenement(m.source, { type: 'apprend', hey: true, reste: HEYS });
  }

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
      const w = new Worker(path.join(__dirname, 'travailleur.js'), { workerData: { dossier, seuil: SEUILS[reg.sensibilite], modeles: vecteurs(), refus: refus(), jarvis: avecJarvis() } });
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
    if (m.type === 'mot') { motAppris(m); return; }
    if (m.type === 'faux') { refuses.nombre++; refuses.dernier = new Date().toLocaleString('fr-CA'); return; }
    if (m.type === 'eveil') {
      noterReveil(m);
      etatsEnCours[m.source] = jarvis.lireEtats();
      if (global.panneauGeminiReveil) global.panneauGeminiReveil();   // ouvre la connexion pendant que la personne parle
      const sortie = (global.panneauPlugins || {}).sortie;
      if (sortie) sortie.reveiller();   // le Google Home se prépare à répondre
      calme.baisser();                  // ce qui joue baisse, pour bien entendre la personne
      evenement(m.source, { type: 'ecoute' });
    } else if (m.type === 'rien') { noterSuite('rien dit'); calme.remonter(0); evenement(m.source, { type: 'rien' }); }
    else if (m.type === 'phrase') traiter(m.source, { son: Buffer.from(m.son), modele: m.modele, score: m.score }).catch(noter);
  }

  // Ce qui joue baisse pendant qu'on parle à Pablo, et remonte quand il a répondu
  const calme = creerCalme(baisses => { reg.baisses = baisses; sauver(); }, reg.baisses);
  const dureeDite = texte => 1500 + texte.length * 75;   // estimée, quand c'est la page qui parle

  function noterNiveau(m) {
    const x = micros[m.source];
    if (!x) return;
    x.db = m.db;
    // Le meilleur score des 15 dernières secondes, pour voir dans les Réglages si « Hey Pablo » passe bien
    if (m.score >= (x.meilleur || 0) || Date.now() - x.meilleurA > 15000) { x.meilleur = m.score; x.meilleurA = Date.now(); }
  }

  const jarvis = creerJarvis(e => evenement(jarvis.source, Object.assign({ type: 'ecran' }, e)),
    message => repondre(jarvis.source, { reponse: message, entendu: '', probleme: true }),
    texte => { const sortie = hautParleur(jarvis.source); if (sortie) sortie.preparer(texte); });

  // Le Google Home, si la réponse doit sortir de là
  const muets = {};               // source -> la page a coupé la voix du panneau
  function hautParleur(source) {
    const sortie = (global.panneauPlugins || {}).sortie;
    return sortie && sortie.active() && !muets[source] ? sortie : null;
  }

  // Pendant que Pablo parle, le micro l'entend aussi : on n'écoute pas le temps de la réponse.
  // La durée est estimée. Avec le Google Home, on attend qu'il commence (silence), puis qu'il finisse (parlee).
  // ATTENTE_SORTIE : le temps que le Google Home prend au pire pour commencer (PATIENCE, dans sortie).
  function repondre(source, r) {
    const sortie = r.reponse && hautParleur(source);
    if (worker && r.reponse) worker.postMessage({ type: 'repos', source, ms: 1500 + r.reponse.length * 75 + (sortie ? ATTENTE_SORTIE : 0) });
    evenement(source, Object.assign({ type: 'reponse', dit: !!sortie }, r));
    // Occupé ou débranché : la page dit ce qui reste
    if (sortie) {
      sortie.repondre(r.reponse).catch(e => {
        const reste = e.reste || r.reponse;
        evenement(source, { type: 'dire', texte: reste });
        calme.remonter(dureeDite(reste));
      });
    } else calme.remonter(dureeDite(String(r.reponse || '')));   // avec le Google Home, c'est « parlee » qui le dit
  }

  async function traiter(source, phrase) {
    const etats = etatsEnCours[source];
    delete etatsEnCours[source];
    demandes = demandes.filter(t => Date.now() - t < 60000);
    if (demandes.length >= PAR_MINUTE) { calme.remonter(0); return evenement(source, { type: 'rien' }); }   // la télé qui répète « Pablo » ne vide pas la limite gratuite
    demandes.push(Date.now());
    evenement(source, { type: 'reflechit' });
    jarvis.source = source;
    try {
      const r = await jarvis.repondre(phrase, etats);
      if (phrase.son) noterSuite(r.ignore ? 'ignoré' : 'compris', r.transcription);
      if (r.ignore) {
        calme.remonter(0);
        // Un son aussi proche que les vrais « Hey Pablo » : l'IA s'est peut-être trompée, on ne le refuse pas
        if (phrase.modele && phrase.score < 0.5 && r.nom === 'aucun' && !avecJarvis()) refuser(phrase.modele);
        return evenement(source, { type: 'rien' });
      }
      if (phrase.modele && r.nom === (avecJarvis() ? 'jarvis' : 'pablo')) apprendreTout(phrase.modele);   // l'IA confirme que c'était « Hey Pablo »
      if (r.fin && !r.reponse) { calme.remonter(0); return evenement(source, { type: 'fin' }); }   // « bye » : il se tait tout de suite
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
    if (m) return pret ? 'J\'écoute « ' + nom() + ' »' : erreur || 'Installation de l\'oreille de Pablo (une seule fois, environ 1 minute)…';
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
      // Pour parler à Pablo en écrivant (Réglages > Tablette)
      essai: { label: 'Écrire à Pablo', run: async ({ texte, source }) => {
        texte = String(texte || '').trim().slice(0, 500);
        if (!texte) throw new Error('Écris une phrase');
        traiter(String(source || TABLETTE).slice(0, 40), { texte }).catch(noter);
        return 'OK';
      } },
      // La page attend ici le prochain événement (jusqu'à 25 s) : la bulle apparaît tout de suite, sans redemander sans arrêt
      attendre: { label: 'Prochain événement', run: async ({ depuis, source, muet }) => {
        if (source) muets[String(source).slice(0, 40)] = muet === true;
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
      // Dire « Hey Pablo » 5 fois : le micro de la tablette apprend la voix (ou l'oublie)
      apprendre: { label: 'Apprendre ma voix', run: async () => {
        if (!micros[TABLETTE] || !pret) throw new Error('Le micro de la tablette n\'écoute pas en ce moment');
        finApprentissage();
        worker.postMessage({ type: 'apprendre', source: TABLETTE, quoi: 'mot' });
        cours = { source: TABLETTE, exemples: [], heys: null, minuterie: setTimeout(() => { finApprentissage(); evenement(TABLETTE, { type: 'rien' }); }, APPRENTISSAGE_MAX) };
        evenement(TABLETTE, { type: 'apprend', reste: EXEMPLES });
        return 'OK';
      } },
      // La page ne dit pas la réponse (voix coupée) : pas besoin d'attendre la fin
      muet: { label: 'Réponse affichée seulement', run: async ({ source }) => {
        if (worker) worker.postMessage({ type: 'repos', source: String(source || TABLETTE), ms: APRES_PAROLE });
        return 'OK';
      } },
      reveils: { label: 'Derniers réveils', run: async () => ({ reveils, refuses, exemples: reg.modeles.length }) },
      oublierSouvenir: { label: 'Oublier un souvenir', run: async ({ id }) => { memoire.oublier(id); return 'OK'; } },
      oublierVoix: { label: 'Oublier ma voix', run: async () => { finApprentissage(); reg.mot = 'jarvis'; reg.refus = []; garderVoix([]); return 'OK'; } },
      reglages: { label: 'Réglages', run: async (p) => {
        if (typeof p.actif === 'boolean') reg.actif = p.actif;
        if (SEUILS[p.sensibilite]) reg.sensibilite = p.sensibilite;
        sauver();
        if (worker) worker.postMessage({ type: 'seuil', seuil: SEUILS[reg.sensibilite] });
        return { actif: reg.actif, sensibilite: reg.sensibilite };
      } },
    },
    fichier(req, res, url) {
      const source = String(url.searchParams.get('source') || '').replace(/[^\w-]/g, '').slice(0, 40);
      if (url.pathname !== '/f/voix/micro' || req.method !== 'POST' || !source) { res.writeHead(404); res.end(); return; }
      micro(req, res, source);
    },
    // Fait dire une phrase par la tablette, même la nuit (réveil, quand le Google Home ne répond pas)
    annoncer(texte) { repondre(TABLETTE, { reponse: texte, entendu: '' }); },
    // Le Google Home parle : aucun micro n'écoute « Hey Pablo » pendant ce temps
    silence(ms) { if (worker) Object.keys(micros).forEach(source => worker.postMessage({ type: 'repos', source, ms })); },
    // Il a fini de parler : on peut lui répondre tout de suite
    parlee() { this.silence(APRES_PAROLE); calme.remonter(0); },
    calme,
    async status() {
      const m = micros[TABLETTE];
      return { actif: reg.actif, sensibilite: reg.sensibilite, memoire: memoire.liste(), reveils: reveils.slice(-5), etat: etatTexte(), version: pont.version,
        voix: { pablo: !avecJarvis(), exemples: reg.modeles.filter(m => !m.auto).length, auto: reg.modeles.filter(m => m.auto).length, cours: resteApprendre(), hey: !!(cours && cours.heys) },
        cle: !!(global.panneauGeminiPret && global.panneauGeminiPret()), dernier,
        micro: m && pret ? { db: m.db, score: Math.round((m.meilleur || 0) * 100), seuil: Math.round(SEUILS[reg.sensibilite] * 100) } : null };
    },
  };
};
