// Sortie du son : tout ce que le panneau dit ou joue sort du Google Home au lieu de la tablette.
// - La voix (alertes, appels, réponses de Pablo) : fabriquée ici (voixfr.js), puis jouée par le haut-parleur (cast.js).
// - Les vidéos de la section Photos : l'image reste sur la tablette, le son part au haut-parleur, et la page suit sa position.
// Si le haut-parleur est débranché ou joue déjà de la musique, on renvoie une erreur : la page joue le son elle-même, comme avant.
// Réglages gardés dans sortie.json : { actif, id, nom, modele, ip, port, decalage, voix }.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Cast, Occupe } = require('./cast');
const { chercher } = require('./decouverte');
const voixfr = require('./voixfr');
const enMp3 = require('./mp3');
const PHRASES = require('./phrases');

const FICHIER = path.join(__dirname, '..', '..', 'sortie.json');
const PATIENCE = 15000;          // au-delà, la phrase n'est plus d'actualité : la tablette la dit
const PANNE = 20000;             // haut-parleur débranché : pendant ce temps, la tablette parle tout de suite sans l'attendre
const PATIENCE_SUITE = 40000;    // les phrases suivantes d'une longue réponse : la précédente finit d'abord de jouer
const MORCEAU = 60;              // caractères : on ne coupe pas plus petit que ça
const APRES_SON = 600;           // silence à la fin de chaque son (parleur.js) : pas besoin de l'attendre
const DEBUT_SON = 700;           // un son qui s'arrête avant ça n'a pas vraiment joué
const AVANT_REDITE = 400;        // on le laisse finir son erreur avant de lui redonner la phrase
const ENDORMI = 20000;           // sans son depuis ce temps, le haut-parleur rate souvent le premier
const DOUBLON = 8000;            // la même alerte envoyée par plusieurs écrans ouverts
const REPOS = 5 * 60000;         // connexion gardée un peu, pour répondre plus vite la fois d'après
const CHANSON_BASSE = 0.08;      // pendant que quelqu'un parle à Pablo
const ATTENTION_MAX = 60000;     // au cas où on ne saurait jamais que la personne a fini
const CHANSON_MAX = 10 * 60000;  // réveil : après ça, Pablo parle même si la chanson n'est pas finie
const PAGE_PERDUE = 20000;       // la page de la vidéo ne donne plus de nouvelles : on arrête le son

// 12 secondes de silence en WAV (8 kHz, 16 bits)
const SILENCE = (() => {
  const hz = 8000, n = hz * 2 * 12, b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(hz, 24); b.writeUInt32LE(hz * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
})();
const pause = ms => new Promise(r => setTimeout(r, ms));

module.exports = () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return null;   // la voix est faite pour le serveur (Z200)

  let reg = { actif: false, id: '', nom: '', modele: '', ip: '', port: 0, decalage: 0, voix: 'pablo' };
  try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) { /* premier démarrage */ }
  const sauver = () => fs.writeFileSync(FICHIER, JSON.stringify(reg));
  let trouves = [], dernierProbleme = '';
  const incidents = [];            // les 10 derniers problèmes, avec l'heure : pour comprendre pourquoi il s'est tu
  const cast = new Cast();
  // Les dernières nouvelles du haut-parleur (action « journal ») : pour comprendre une phrase qui n'est pas sortie
  const journal = [];
  function noterRecu(quoi, m = {}) {
    journal.push([new Date().toISOString().slice(11, 23), quoi, m.mediaSessionId, m.playerState, m.idleReason, m.extendedStatus && m.extendedStatus.playerState, m.currentTime, m.detail]);
    if (journal.length > 120) journal.shift();
  }
  cast.on('recu', o => {
    if (Array.isArray(o.status) && o.status.length) o.status.forEach(m => noterRecu(o.type, m));
    else noterRecu(o.type + (o.status && o.status.applications ? ' ' + o.status.applications.map(a => a.appId).join(',') : ' vide'), { detail: o.detailedErrorCode || o.reason });
  });
  const noter = e => {
    dernierProbleme = e.message;
    incidents.push({ quand: new Date().toLocaleString('fr-CA'), message: e.message });
    if (incidents.length > 10) incidents.shift();
    console.error('[sortie] ' + e.message);
  };

  // Les 10 dernières phrases, avec leur durée et le temps qu'elles ont vraiment joué : montre si le haut-parleur en a coupé une
  const paroles = [];
  function noterParole(texte, duree, joue) {
    paroles.push({ quand: new Date().toLocaleString('fr-CA'), texte, duree: Math.round(duree * 10) / 10, joue: Math.round(joue * 10) / 10 });
    if (paroles.length > 10) paroles.shift();
  }

  // ---- Sons offerts au haut-parleur : une adresse impossible à deviner, qui disparaît après ----
  const sons = {};
  function offrir(son, type, minutes) {
    const id = crypto.randomBytes(16).toString('hex');
    sons[id] = Object.assign({ type }, son);
    setTimeout(() => { delete sons[id]; }, minutes * 60000).unref();
    return 'http://' + cast.monAdresse + ':' + global.panneauPort + '/f/sortie/' + id; // NOSONAR : réseau de la maison, le panneau n'a pas de https
  }

  // ---- Connexion ----
  let connexion = null, repos = null, panneJusqua = 0;
  let chanson = null;              // réveil : { url, type, titre, encore, depuis, position, coupee, finie }
  async function ouvrir() {
    try { await cast.connecter(reg.ip, reg.port); }
    catch (e) {
      // La box lui a peut-être donné une autre adresse : on le cherche par son identité
      const x = (await chercher()).find(a => a.id === reg.id);
      if (!x) throw new Error(reg.nom + ' est introuvable sur le Wi-Fi');
      Object.assign(reg, { ip: x.ip, port: x.port, nom: x.nom });
      sauver();
      await cast.connecter(reg.ip, reg.port);
    }
  }
  async function connecter() {
    if (!reg.actif) throw new Error('Aucun haut-parleur choisi');
    clearTimeout(repos);
    repos = setTimeout(() => { if (!video && !chanson) cast.fermer(); }, REPOS);
    repos.unref();
    if (cast.ouvert) return;
    if (Date.now() < panneJusqua) throw new Error(reg.nom + ' ne répond pas');
    if (!connexion) {
      connexion = ouvrir().catch(e => { panneJusqua = Date.now() + PANNE; throw e; }).finally(() => { connexion = null; });
    }
    await connexion;
  }

  // Lance un son. Si la connexion est morte en silence, on en ouvre une neuve et on réessaie une fois.
  async function lancer(f, encoreUtile) {
    try { return await f(); }
    catch (e) {
      if (e instanceof Occupe) throw e;
      cast.fermer();
      if (!encoreUtile()) throw e;
      noter(new Error(e.message + ' : reconnexion'));
      await connecter();
      return f();
    }
  }

  // Un son à la fois
  let file = Promise.resolve();
  function enfiler(f) {
    const p = file.then(f);
    file = p.catch(() => {});
    return p;
  }

  // ---- Voix ----
  let video = null;
  const recents = {};              // texte -> { quand, promesse }

  // Le MP3 reste avec la phrase : il n'est fait qu'une fois. Sans ffmpeg, on envoie le WAV.
  async function avecMp3(v) {
    if (!v.mp3) v.mp3 = await enMp3(v.son).catch(e => { noter(e); return null; });
    return v;
  }

  // encore() : faux si on n'en veut plus quand son tour arrive (réveil arrêté)
  // suit : une autre phrase vient après, donc Pablo n'a pas fini de parler
  function dire(texte, patience = PATIENCE, encore = () => true, suit = false) {
    const limite = Date.now() + patience;
    const prete = Promise.all([voixfr.fabriquer(texte).then(avecMp3), connecter()]);
    prete.catch(() => {});         // l'erreur est lue plus bas, quand son tour arrive
    return new Promise((resolve, reject) => {
      const tard = setTimeout(() => reject(new Error('Le haut-parleur est trop lent')), patience);
      enfiler(async () => {
        const [v] = await prete;
        if (video) throw new Error('Une vidéo joue déjà dans le haut-parleur');
        if (Date.now() > limite) return;
        if (!encore()) throw new Error('Arrêté');
        const oreille = global.panneauPlugins && global.panneauPlugins.voix;
        if (oreille && oreille.silence) oreille.silence(v.duree * 1000 + 2500 + (suit ? PATIENCE : 0));   // Pablo ne s'écoute pas parler
        couperChanson();
        const charger = (son, type) => cast.charger(offrir({ data: son }, type, 5), type, 'Panneau');
        await lancer(() => (v.mp3 ? charger(v.mp3, 'audio/mpeg') : charger(v.son, 'audio/wav')), () => Date.now() < limite);
        clearTimeout(tard);
        await regler(1);
        let debut = Date.now();
        if (!await joueVraiment()) {
          noter(new Error('Phrase coupée au début, redite'));
          await pause(AVANT_REDITE);
          await charger(v.son, 'audio/wav');   // l'autre format, au cas où c'est le MP3 qu'il refuse
          debut = Date.now();
          if (!await joueVraiment()) throw new Error('Le haut-parleur n\'a pas joué la phrase');   // la tablette la dit
        }
        resolve('OK');
        await cast.finir(v.duree * 1000 + 3000);
        const fin = debut + v.duree * 1000;
        dernierSon = Date.now();
        noterParole(texte, v.duree, (Date.now() - debut) / 1000);
        // Des nouvelles vides du lecteur ressemblent à une fin : la phrase suivante ne doit jamais couper celle-ci
        await new Promise(r => setTimeout(r, Math.max(0, fin - APRES_SON - Date.now())));
        if (suit) return;
        await reprendreChanson();
        if (oreille && oreille.parlee) oreille.parlee();   // la conversation peut continuer
      }).catch(e => { clearTimeout(tard); reject(e); return reprendreChanson(); });
    });
  }

  // Endormi, le haut-parleur s'arrête sur une erreur au début du premier son. On lui joue donc un silence pendant que
  // la personne parle : c'est lui qui est raté, pas la réponse. La réponse le remplace dès qu'elle est prête.
  let dernierSon = 0;
  async function echauffer() {
    await connecter();
    await enfiler(async () => {
      if (video || chanson || Date.now() - dernierSon < ENDORMI) return;
      const charger = () => cast.charger(offrir({ data: SILENCE }, 'audio/wav', 1), 'audio/wav', 'Panneau');
      await charger();
      if (!await joueVraiment()) await charger();
      dernierSon = Date.now();
    });
  }

  // Le son vient de partir : joue-t-il pour vrai ? Ses nouvelles arrivent parfois en désordre, alors s'il a l'air arrêté
  // on le lui redemande quelques fois avant de le croire.
  async function joueVraiment() {
    await Promise.race([cast.finir(DEBUT_SON), pause(DEBUT_SON)]);
    for (let i = 0; cast.arrete && i < 3; i++) {
      await pause(300);
      await cast.preparer();
      await cast.actualiser();
    }
    return !cast.arrete;
  }

  // Une réponse de Pablo. Longue, elle est dite phrase par phrase : la première sort sans attendre que tout soit fabriqué.
  function couper(net) {
    const l = [];
    net.split(/(?<=[.!?…])\s+/).forEach(p => {
      if (l.length && l[l.length - 1].length < MORCEAU) l[l.length - 1] += ' ' + p; else l.push(p);
    });
    return l;
  }
  const preparer = texte => couper(voixfr.nettoyer(texte)).forEach(p => voixfr.fabriquer(p, true).catch(() => {}));   // l'erreur est lue au moment de parler
  async function repondre(texte) {
    const net = voixfr.nettoyer(texte), l = couper(net);
    if (!net) return;
    recents[net] = { quand: Date.now(), promesse: Promise.resolve('OK'), serveur: true };
    preparer(texte);
    for (let i = 0; i < l.length; i++) {
      try {
        if (video) throw new Error('Une vidéo joue déjà dans le haut-parleur');
        await dire(l[i], i ? PATIENCE_SUITE : PATIENCE, undefined, i < l.length - 1);
      } catch (e) { noter(e); e.reste = l.slice(i).join(' '); throw e; }
    }
    dernierProbleme = '';
  }

  async function direUneFois(texte, reponse) {
    const net = voixfr.nettoyer(texte);
    if (!net) return 'OK';
    if (!reg.actif) throw new Error('Aucun haut-parleur choisi');
    if (video) throw new Error('Une vidéo joue déjà dans le haut-parleur');
    const r = recents[net];
    if (r && (r.serveur || !reponse) && Date.now() - r.quand < DOUBLON) return r.promesse;
    const promesse = dire(net);
    promesse.then(() => { dernierProbleme = ''; }, noter);
    Object.keys(recents).forEach(k => { if (Date.now() - recents[k].quand > DOUBLON) delete recents[k]; });
    recents[net] = { quand: Date.now(), promesse };
    return promesse;
  }

  // ---- Chansons (réveil) ----
  // Résout quand la chanson commence, avec { fin } : une promesse pour la fin (finie ou arrêtée).
  // Si Pablo parle pendant la chanson, elle s'arrête, puis reprend où elle était.
  async function jouer(son, type, titre, encore) {
    await connecter();
    return enfiler(async () => {
      if (video) throw new Error('Une vidéo joue déjà dans le haut-parleur');
      if (!encore()) throw new Error('Arrêté');
      const c = { url: offrir(son, type, 60), type, titre, encore, depuis: Date.now(), position: 0, coupee: false };
      const fin = new Promise(r => { c.finie = r; });
      await lancer(() => cast.charger(c.url, type, titre), encore);
      chanson = c;                 // la connexion reste ouverte jusqu'au bout, pour savoir quand c'est fini
      suivreChanson(c);
      await appliquerVolume();
      return { fin };
    });
  }
  function suivreChanson(c) {
    cast.finir(CHANSON_MAX).catch(noter).then(() => { if (!c.coupee) finirChanson(c); }).catch(noter);
  }
  function finirChanson(c) {
    if (chanson === c) chanson = null;
    c.finie();
  }
  function couperChanson() {
    const c = chanson;
    if (!c || c.coupee) return;
    c.position = cast.position();
    c.coupee = true;
  }
  async function reprendreChanson() {
    const c = chanson;
    if (!c || !c.coupee) return;
    if (!c.encore() || Date.now() - c.depuis > CHANSON_MAX) return finirChanson(c);
    try {
      await cast.charger(c.url, c.type, c.titre, Math.max(0, c.position - 1));
      c.coupee = false;
      suivreChanson(c);
      await appliquerVolume();
    } catch (e) { noter(e); finirChanson(c); }
  }

  // Quelqu'un parle à Pablo : la chanson baisse presque au silence, puis remonte
  let attention = 0;
  function ecouter(oui) {
    attention = oui ? Date.now() : 0;
    appliquerVolume().catch(noter);
    if (oui) setTimeout(() => appliquerVolume().catch(noter), ATTENTION_MAX + 100).unref();
  }
  function appliquerVolume() {
    const c = chanson;
    if (!c || c.coupee) return Promise.resolve();
    return regler(Date.now() - attention < ATTENTION_MAX ? CHANSON_BASSE : 1);
  }
  let regle = 1;                   // dernier volume demandé pour le son en cours
  async function regler(v) {
    if (v === 1 && regle === 1) return;
    regle = v;
    await cast.volumeSon(v).catch(noter);
  }

  // Volume du Google Home, en pourcentage
  async function volume(pour) {
    await connecter();
    if (pour !== undefined) await cast.reglerVolume(Math.max(0, Math.min(100, Math.round(Number(pour) || 0))) / 100);
    else await cast.lireVolume();
    return enPourcent();
  }
  const enPourcent = () => (cast.volume === null ? null : Math.round(cast.volume * 100));
  let volumeLu = 0;
  function lireVolumeUneFois() {
    if (!reg.actif || cast.volume !== null || Date.now() - volumeLu < 60000) return;
    volumeLu = Date.now();
    volume().catch(noter);
  }

  async function arreterSon() {
    await connecter();             // la connexion a pu se fermer pendant une longue chanson
    await cast.preparer();
    await cast.actualiser();
    await cast.commande('STOP');
  }

  // ---- Vidéos ----
  const surveillance = setInterval(() => { if (video && Date.now() - video.vu > PAGE_PERDUE) arreterVideo(); }, 5000);
  surveillance.unref();
  function arreterVideo() {
    video = null;
    cast.commande('STOP').catch(noter);
  }
  const lecture = () => ({ etat: (cast.media && cast.media.playerState) || 'IDLE', t: cast.position(), decalage: reg.decalage });

  async function jouerVideo({ page, jeton, chemin, t }) {
    const photos = global.panneauPlugins.photos;
    if (!photos || !photos.sonVideo) throw new Error('La section Photos n\'est pas là');
    const fichier = await photos.sonVideo(jeton, chemin);
    if (!fichier) return { muet: true };
    const depart = Math.max(0, Number(t) || 0);
    const moi = { page, fichier, vu: Date.now() };
    await connecter();
    return enfiler(async () => {
      const meme = video && video.page === page && video.fichier === fichier && cast.media && cast.media.playerState !== 'IDLE';
      video = moi;
      try {
        if (meme) await cast.allerA(depart);
        else await lancer(() => cast.charger(offrir({ fichier }, 'audio/mp4', 6 * 60), 'audio/mp4', 'Vidéo du panneau', depart), () => video === moi);
      } catch (e) {
        if (video === moi) { video = null; noter(e); }   // sinon : fermée exprès pendant que le son se préparait
        throw e;
      }
      if (video !== moi) {   // vidéo fermée pendant que le son se préparait
        cast.commande('STOP').catch(noter);
        throw new Error('Vidéo fermée');
      }
      moi.vu = Date.now();
      dernierProbleme = '';
      return lecture();
    });
  }

  // ---- Le haut-parleur vient chercher le son ici (par morceaux, pour pouvoir avancer dans une vidéo) ----
  function servir(req, res, s) {
    const taille = s.data ? s.data.length : fs.statSync(s.fichier).size;
    const plage = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let debut = 0, fin = taille - 1;
    if (plage && (plage[1] || plage[2])) {
      debut = plage[1] ? +plage[1] : Math.max(0, taille - plage[2]);
      if (plage[1] && plage[2]) fin = Math.min(+plage[2], fin);
      if (debut > fin) { res.writeHead(416, { 'Content-Range': 'bytes */' + taille }); return res.end(); }
    }
    const entetes = { 'Content-Type': s.type, 'Content-Length': fin - debut + 1, 'Accept-Ranges': 'bytes' };
    if (plage) entetes['Content-Range'] = 'bytes ' + debut + '-' + fin + '/' + taille;
    res.writeHead(plage ? 206 : 200, entetes);
    if (req.method === 'HEAD') return res.end();
    if (s.data) return res.end(s.data.subarray(debut, fin + 1));
    const f = fs.createReadStream(s.fichier, { start: debut, end: fin });
    f.on('error', () => res.destroy());
    res.on('close', () => f.destroy());
    f.pipe(res);
  }

  // La voix choisie est installée ou démarrée d'avance, pour que la première phrase n'attende pas
  // Puis les phrases courantes, une à la fois : une vraie réponse n'attend jamais plus qu'une phrase
  async function phrasesCourantes() {
    for (const p of PHRASES) await voixfr.fabriquer(p, true);
  }
  const preparerVoix = () => { voixfr.choisir(reg.voix).then(() => voixfr.preparer()).then(phrasesCourantes).catch(noter); };
  if (reg.actif) preparerVoix();

  return {
    name: 'Sortie du son',
    icon: '🔊',
    fichierLibre: true,   // le haut-parleur n'a pas le jeton du panneau ; chaque adresse est secrète et temporaire
    actions: {
      chercher: { label: 'Chercher les haut-parleurs', run: async () => {
        trouves = await chercher();
        return trouves.map(({ id, nom, modele }) => ({ id, nom, modele }));
      } },
      journal: { label: 'Dernières nouvelles du haut-parleur', run: async () => journal },
      // id vide : le son revient sur la tablette
      choisir: { label: 'Choisir le haut-parleur', run: async ({ id }) => {
        const x = trouves.find(a => a.id === id);
        if (id && !x) throw new Error('Refais la recherche des haut-parleurs');
        if (video) arreterVideo();
        cast.fermer();
        cast.volume = null; volumeLu = 0;
        Object.assign(reg, x || {}, { actif: !!x });
        dernierProbleme = ''; panneJusqua = 0;
        sauver();
        if (x) preparerVoix();
        return 'OK';
      } },
      voix: { label: 'Choisir la voix', run: async ({ nom }) => {
        await voixfr.choisir(nom);
        reg.voix = nom;
        dernierProbleme = '';
        sauver();
        if (reg.actif) preparerVoix();
        return 'OK';
      } },
      decalage: { label: 'Décalage des vidéos', run: async ({ ms }) => {
        reg.decalage = Math.max(-1000, Math.min(1000, Math.round(Number(ms) || 0)));
        sauver();
        return reg.decalage;
      } },
      // pour : un pourcentage ; plus : de combien monter (ou baisser, si négatif)
      volume: { label: 'Volume du Google Home', run: async ({ pour, plus }) => volume(plus ? (await volume()) + Number(plus) : pour) },
      dire: { label: 'Dire une phrase', run: ({ texte, reponse }) => direUneFois(texte, reponse === true) },
      video: { label: 'Son d\'une vidéo', run: async (p) => {
        p.page = String(p.page || '');
        if (p.quoi === 'jouer') return jouerVideo(p);
        if (!video || video.page !== p.page) return { etat: 'IDLE', t: 0, decalage: reg.decalage };
        video.vu = Date.now();
        if (p.quoi === 'pause') await cast.commande('PAUSE');
        else if (p.quoi === 'fin') arreterVideo();
        else await cast.actualiser();
        return lecture();
      } },
    },
    active: () => reg.actif,
    preparer, repondre,
    // Pablo vient d'entendre son nom : la connexion est prête quand sa réponse arrive
    reveiller() { if (reg.actif) echauffer().catch(e => { if (!(e instanceof Occupe)) noter(e); }); },
    // Pour le plugin réveil
    // avance : fabrique la voix d'une phrase qui sera dite bientôt (en mémoire seulement)
    avance: texte => voixfr.fabriquer(voixfr.nettoyer(texte)),
    annoncer: async (texte, patience, encore) => dire(voixfr.nettoyer(texte), patience, encore),
    jouer,
    arreter: arreterSon,
    ecouter, volume,
    silencieux: () => file,        // résout quand plus rien n'est en train d'être dit
    nom: () => (reg.actif ? reg.nom : ''),
    fichier(req, res, url) {
      const s = sons[url.pathname.split('/')[3]];
      if (!s || !/^(GET|HEAD)$/.test(req.method)) { res.writeHead(404); return res.end(); }
      servir(req, res, s);
    },
    async status() {
      lireVolumeUneFois();
      return { actif: reg.actif, id: reg.id, nom: reg.nom, modele: reg.modele, decalage: reg.decalage, volume: enPourcent(), chanson: chanson ? chanson.titre : '', voix: voixfr.etat(), probleme: dernierProbleme, incidents, paroles };
    },
  };
};
