// Maison > Température et Maison > Télécommandes : BroadLink RM4 mini, directement sur le Wi-Fi (broadlink.js).
// - température et humidité par le câble capteur HTS2, avec les 24 dernières heures ;
// - télécommandes infrarouges : on apprend chaque bouton une fois avec la vraie télécommande.
// L'appareil, les télécommandes et leurs codes restent ici (infrarouge.json, jamais dans le code).
// Compatible Node 13 (tablette Android 6) : pas de fetch, pas de « ?. ».
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const broadlink = require('./broadlink');
const led = require('./led');
const { creerVolume, sens } = require('./volume');

const FILE = path.join(__dirname, '..', '..', 'infrarouge.json');
const JOUR = 24 * 3600e3, PAS_HIST = 10 * 60000, DUREE_APPRENTISSAGE = 30000;
// La page Maison demande l'état aux 5 secondes quand elle est ouverte; sinon une lecture par minute suffit
const LECTURE_MIN = 4000;
// Plusieurs appuis de suite : trop collés, l'appareil les prend pour un seul bouton tenu enfoncé
const ENTRE_APPUIS = 300;

// Boutons proposés selon le genre : il reste à les apprendre un par un
const GENRES = {
  son: ['Marche / Arrêt', 'Volume +', 'Volume −', 'Muet', 'Basses', 'Source', 'Bluetooth'],
  tele: ['Marche / Arrêt', 'Volume +', 'Volume −', 'Muet', 'Source', 'Retour'],
  clim: ['Froid 21°', 'Froid 23°', 'Ventilateur', 'Éteindre'],
  ventilo: ['Marche / Arrêt', 'Vitesse', 'Rotation', 'Minuterie'],
  autre: ['Marche / Arrêt'],
  led: [],   // on choisit d'abord le modèle (ledEssayer, puis ledChoisir)
};

const nouvelId = () => crypto.randomBytes(5).toString('hex');
const texte = (t, n) => String(t || '').trim().slice(0, n || 30);

module.exports = () => {
  const data = { appareil: null, telecommandes: [], hist: [] };
  try { Object.assign(data, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* premier démarrage */ }
  // Écrit à côté puis renomme : une panne de courant ne fait pas perdre les boutons appris
  function save() {
    try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(data, null, 1)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { console.error('[infrarouge] ' + e.message); }
  }

  let objet = null, recherche = null, derniereRecherche = 0, lecture = null, derniereLecture = 0;
  let etat = { enLigne: null, temp: null, hum: null, capteur: null, maj: 0, erreur: '' };
  let app = null;   // apprentissage en cours : { tel, bouton, debut, fini, ok, erreur }

  function client() {
    if (!data.appareil) throw new Error('Aucun RM4 mini connecté au panneau');
    if (!objet) objet = broadlink.appareil(data.appareil);
    return objet;
  }

  // Un appui à la fois, même si une longue série est en cours
  let file = Promise.resolve();
  function appuyer(b) {
    const code = Buffer.from(b.code, 'base64');
    const p = file.then(() => client().envoyer(code));
    file = p.then(() => new Promise(r => setTimeout(r, broadlink.duree(code) + ENTRE_APPUIS)), () => null);
    return p;
  }
  const volume = creerVolume(appuyer, save);

  async function lire() {
    derniereLecture = Date.now();
    try {
      const c = await client().capteurs();
      etat = { enLigne: true, capteur: !!c, temp: c ? c.temp : null, hum: c ? c.hum : null, maj: Date.now(), erreur: '' };
      if (c) historique(c);
    } catch (e) {
      etat.erreur = e.message;
      etat.enLigne = false;
      // Il a peut-être changé d'adresse : on le cherche (au plus aux 10 minutes)
      if (e.code === 'ETIMEDOUT' && Date.now() - derniereRecherche > 10 * 60000) chercher().catch(() => null);
    }
  }
  function historique(c) {
    const h = data.hist, der = h[h.length - 1], t = Date.now();
    if (der && t - der[0] < PAS_HIST) return;
    h.push([t, Math.round(c.temp * 10) / 10, Math.round(c.hum)]);
    data.hist = h.filter(x => t - x[0] <= JOUR);
    save();
  }
  function rafraichir(force) {
    if (!data.appareil) return Promise.resolve();
    if (lecture) return lecture;
    if (!force && Date.now() - derniereLecture < LECTURE_MIN) return Promise.resolve();
    lecture = lire().then(() => { lecture = null; });
    return lecture;
  }

  // Garde l'appareil déjà connu s'il répond encore; sinon prend le premier qui parle le langage des RM4
  async function choisir(liste) {
    const connu = data.appareil && liste.find(x => x.mac === data.appareil.mac);
    if (connu) return connu;
    if (data.appareil) return null;
    let verrou = false;
    for (const x of liste.sort((a, b) => (b.modele ? 1 : 0) - (a.modele ? 1 : 0))) {
      if (x.verrou) { verrou = true; continue; }
      try { await broadlink.appareil(x).capteurs(); return x; } catch (e) { /* autre appareil BroadLink (prise, ampoule…) */ }
    }
    if (verrou) throw new Error('RM4 trouvé, mais verrouillé. Désactive « Lock device » dans l\'appli BroadLink, puis réessaie.');
    return null;
  }
  async function chercherVraiment(ip) {
    derniereRecherche = Date.now();
    const x = await choisir(await broadlink.decouvrir(ip));
    if (!x) return null;
    data.appareil = { ip: x.ip, mac: x.mac, type: x.type, nom: x.nom, modele: x.modele || 'BroadLink' };
    objet = null; save();
    await rafraichir(true);
    return data.appareil;
  }
  function chercher(ip) {
    if (!recherche) {
      const fin = () => { recherche = null; };
      recherche = chercherVraiment(ip);
      recherche.then(fin, fin);
    }
    return recherche;
  }

  setInterval(() => { if (Date.now() - derniereLecture > 60000) rafraichir(); }, 15000);
  setInterval(() => { if (data.appareil) broadlink.signal(data.appareil.ip); }, 2 * 60000);
  // Au démarrage : on cherche le RM4 tout seul si aucun n'est connecté (sauf s'il a été retiré exprès)
  setTimeout(() => { if (data.appareil) rafraichir(true); else if (!data.retire) chercher().catch(e => { etat.erreur = e.message; }); }, 5000);

  function telecommande(id) {
    const t = data.telecommandes.find(x => x.id === id);
    if (!t) throw new Error('Télécommande introuvable');
    return t;
  }
  function bouton(tel, id) {
    const b = telecommande(tel).boutons.find(x => x.id === id);
    if (!b) throw new Error('Bouton introuvable');
    return b;
  }

  function modeleLed(id) {
    if (!Object.keys(led.MODELES).includes(id)) throw new Error('Modèle de bande LED inconnu');
    return led.MODELES[id].boutons;
  }

  async function suivreApprentissage(a) {
    try {
      while (app === a && Date.now() - a.debut < DUREE_APPRENTISSAGE) {
        await new Promise(r => setTimeout(r, 1000));
        if (app !== a) return;
        const code = await client().lireCode();
        if (!code || app !== a) continue;
        bouton(a.tel, a.bouton).code = code.toString('base64');
        save();
        a.ok = true; a.fini = true;
        return;
      }
      a.erreur = 'Aucun signal reçu. Approche la télécommande à environ 5 cm du RM4 et réessaie.';
    } catch (e) { a.erreur = e.message; }
    a.fini = true;
  }

  return {
    name: 'Infrarouge',
    icon: '📡',
    async status() {
      rafraichir();
      const a = data.appareil;
      return {
        appareil: a ? { ip: a.ip, nom: a.nom, modele: a.modele } : null,
        recherche: !!recherche, etat, hist: data.hist,
        // Les codes restent au serveur : la page a juste besoin de savoir si le bouton est appris
        telecommandes: data.telecommandes.map(t => ({ id: t.id, nom: t.nom, genre: t.genre, ...volume.etat(t), boutons: t.boutons.map(b => ({ id: b.id, nom: b.nom, couleur: b.couleur || '', appris: !!b.code })) })),
        apprentissage: app,
        ledModeles: Object.keys(led.MODELES).map(id => ({ id, nom: led.MODELES[id].nom })),
      };
    },
    actions: {
      chercher: {
        label: 'Chercher le RM4 mini',
        run: async ({ ip }) => {
          ip = texte(ip);
          if (ip && !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('Adresse IP invalide (ex. 192.168.2.45)');
          if (recherche) await recherche.catch(() => null);
          const a = await chercher(ip || undefined);
          if (!a) throw new Error(ip ? 'Aucun RM4 ne répond à ' + ip : 'Aucun RM4 trouvé. Vérifie qu\'il est sur le même Wi-Fi, ou entre son adresse IP.');
          return a.modele + ' connecté ✓';
        },
      },
      oublier: {
        label: 'Retirer le RM4 mini',
        run: async () => {
          data.appareil = null; data.retire = true; objet = null; app = null;
          etat = { enLigne: null, temp: null, hum: null, capteur: null, maj: 0, erreur: '' };
          save();
          return 'RM4 retiré du panneau (tes télécommandes sont gardées)';
        },
      },
      telAjouter: {
        label: 'Ajouter une télécommande',
        run: async ({ nom, genre }) => {
          nom = texte(nom);
          if (!nom) throw new Error('Donne un nom à la télécommande');
          const g = Object.keys(GENRES).includes(genre) ? genre : 'autre';
          const t = { id: nouvelId(), nom, genre: g, boutons: GENRES[g].map(n => ({ id: nouvelId(), nom: n, code: '' })) };
          data.telecommandes.push(t); save();
          return t.id;
        },
      },
      telNommer: {
        label: 'Renommer une télécommande',
        run: async ({ tel, nom }) => {
          const t = telecommande(tel);
          t.nom = texte(nom) || t.nom; save();
          return 'OK';
        },
      },
      telSupprimer: {
        label: 'Supprimer une télécommande',
        run: async ({ tel }) => {
          telecommande(tel);
          data.telecommandes = data.telecommandes.filter(x => x.id !== tel); save();
          return 'Télécommande supprimée';
        },
      },
      boutonAjouter: {
        label: 'Ajouter un bouton',
        run: async ({ tel, nom }) => {
          nom = texte(nom, 20);
          if (!nom) throw new Error('Donne un nom au bouton');
          const b = { id: nouvelId(), nom, code: '' };
          telecommande(tel).boutons.push(b); save();
          return b.id;
        },
      },
      boutonNommer: {
        label: 'Renommer un bouton',
        run: async ({ tel, bouton: id, nom }) => {
          const b = bouton(tel, id);
          b.nom = texte(nom, 20) || b.nom; save();
          return 'OK';
        },
      },
      boutonSupprimer: {
        label: 'Supprimer un bouton',
        run: async ({ tel, bouton: id }) => {
          bouton(tel, id);
          const t = telecommande(tel);
          t.boutons = t.boutons.filter(x => x.id !== id); save();
          return 'Bouton supprimé';
        },
      },
      apprendre: {
        label: 'Apprendre un bouton',
        run: async ({ tel, bouton: id }) => {
          bouton(tel, id);
          await client().apprendre();
          app = { tel, bouton: id, debut: Date.now(), fini: false, ok: false, erreur: '' };
          suivreApprentissage(app).catch(() => null);
          return 'OK';
        },
      },
      annuler: { label: 'Annuler l\'apprentissage', run: async () => { app = null; return 'OK'; } },
      ledEssayer: {
        label: 'Essayer un modèle de bande LED',
        // Allume, puis met en rouge : la bonne bande devient rouge
        run: async ({ modele }) => {
          const l = modeleLed(modele), rouge = l.find(x => x[0] === 'Rouge');
          await client().envoyer(led.necVersBroadlink(l[0][1]));
          await new Promise(r => setTimeout(r, 600));
          await client().envoyer(led.necVersBroadlink(rouge[1]));
          return 'OK';
        },
      },
      ledChoisir: {
        label: 'Garder un modèle de bande LED',
        run: async ({ tel, modele }) => {
          const t = telecommande(tel);
          t.boutons = modeleLed(modele).map(([nom, code, couleur]) => ({ id: nouvelId(), nom, couleur: couleur || '', code: led.necVersBroadlink(code).toString('base64') }));
          save();
          return 'Bande LED prête ✓';
        },
      },
      envoyer: {
        label: 'Appuyer sur un bouton',
        run: async ({ tel, bouton: id, fois }) => {
          const b = bouton(tel, id), n = Math.max(1, Math.min(30, Math.round(Number(fois)) || 1));
          if (!b.code) throw new Error('Ce bouton n\'est pas encore appris');
          const t = telecommande(tel), son = sens(b) !== 0;
          if (son) volume.arreter(t);
          for (let i = 0; i < n; i++) { await appuyer(b); volume.compter(t, b); }
          if (son) save();
          return 'OK';
        },
      },
      // Répond tout de suite : ça peut prendre une vingtaine de secondes la première fois
      volume: {
        label: 'Mettre le volume à un pourcentage',
        run: async ({ tel, niveau }) => {
          const t = telecommande(tel), v = Number(niveau);
          if (!Number.isFinite(v)) throw new Error('Pourcentage invalide');
          client();
          if (!volume.etat(t).volumeReglable) throw new Error('Apprends d\'abord les boutons Volume + et Volume −');
          volume.mettre(t, Math.max(0, Math.min(100, Math.round(v)))).catch(e => { etat.erreur = e.message; console.error('[infrarouge] ' + e.message); });
          return 'OK';
        },
      },
      crans: {
        label: 'Chiffre affiché au plus fort',
        run: async ({ tel, crans }) => {
          const t = telecommande(tel);
          t.crans = Math.max(5, Math.min(100, Math.round(Number(crans)) || 32));
          t.niveau = null; save();
          return 'OK';
        },
      },
    },
  };
};
