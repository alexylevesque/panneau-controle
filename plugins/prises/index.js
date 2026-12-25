// Maison > Prises : barres d'alimentation et prises intelligentes Geeni (et toute prise Tuya / Smart Life),
// plus les appareils TP-Link Kasa (interrupteur gradateur HS220…), contrôlés directement sur le Wi-Fi (kasa.js).
// Connexion une seule fois : on entre le « code utilisateur » de l'appli Smart Life, puis on scanne le code QR
// affiché sur le panneau avec l'appli. Ensuite chaque prise de chaque barre s'allume et s'éteint d'ici.
// La connexion et les noms donnés aux prises restent sur la tablette (prises.json, jamais dans le code).
// Compatible Node 13 (tablette Android 6) : pas de fetch, pas de « ?. ».
const fs = require('fs');
const path = require('path');
const tuya = require('./tuya');
const kasa = require('./kasa');

const FILE = path.join(__dirname, '..', '..', 'prises.json');
const LUM_MATIN = 50;   // % : le matin, la lumière ne descend pas plus bas tant que le réveil la garde allumée

// Codes Tuya des sorties qu'on sait allumer/éteindre
function estSortie(code, valeur) {
  return typeof valeur === 'boolean' && /^switch(_\d+)?$|^switch_usb\d*$/.test(code);
}
function ordre(code) {
  if (code === 'switch') return 0;
  const m = code.match(/^switch_(\d+)$/); if (m) return +m[1];
  const u = code.match(/^switch_usb(\d*)$/); if (u) return 100 + (+u[1] || 1);
  return 999;
}
function nomParDefaut(code, nb) {
  if (code === 'switch') return nb > 1 ? 'Tout' : 'Prise';
  const m = code.match(/^switch_(\d+)$/); if (m) return 'Prise ' + m[1];
  const u = code.match(/^switch_usb(\d*)$/); if (u) return 'Ports USB' + (u[1] && u[1] !== '1' ? ' ' + u[1] : '');
  return code;
}

module.exports = () => {
  let data = { noms: {}, cachees: {} };
  try { data = Object.assign(data, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) {}
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(data, null, 1)); } catch (e) {} };

  let api = null;
  function client() {
    if (!data.jeton) return null;
    if (!api) api = tuya.client(data.jeton, j => { data.jeton = j; save(); });
    return api;
  }

  // État en mémoire
  let barres = [];          // [{ id, nom, enLigne, sorties: [{ code, on }] }]
  let maj = 0, erreur = '', enCours = null, dernierAppel = 0;
  let attente = null;       // connexion QR en cours : { qr, userCode, debut, fini, erreur }

  async function charger() {
    const c = client(); if (!c) return;
    try {
      let liste = [];
      if (!data.maisons || !data.maisons.length || Date.now() - (data.maisonsMaj || 0) > 6 * 3600e3) {
        data.maisons = (await c.maisons()).map(m => String(m.ownerId || m.homeId || m.id));
        data.maisonsMaj = Date.now(); save();
      }
      for (const m of data.maisons) liste = liste.concat(await c.appareils(m));
      const vus = {};
      barres = liste.filter(d => {
        const nouveau = !vus[d.id];
        vus[d.id] = 1;
        return nouveau;
      }).map(d => {
        const st = {};
        (d.status || []).forEach(s => { if (s && s.code !== undefined) st[s.code] = s.value; });
        const codes = Object.keys(st).filter(k => estSortie(k, st[k])).sort((a, b) => ordre(a) - ordre(b));
        return { id: d.id, nom: d.name || d.product_name || 'Prise', enLigne: d.online !== false, sorties: codes.map(k => ({ code: k, on: st[k] })) };
      }).filter(b => b.sorties.length);
      maj = Date.now(); erreur = '';
      if (data.expiree) { data.expiree = false; save(); }
    } catch (e) {
      erreur = e.message;
      // Session refusée par Smart Life : il faut rescanner le code QR
      if (e.code === 1010 || e.code === 1011 || e.code === 1004 || /token/i.test(e.message)) {
        erreur = 'La connexion à Smart Life a expiré. Reconnecte-la (Réglages des prises).';
        data.expiree = true; save();
      }
    }
  }
  function rafraichir(force) {
    if (enCours) return enCours;
    if (!force && Date.now() - dernierAppel < 4000) return Promise.resolve();
    dernierAppel = Date.now();
    enCours = charger().then(() => { enCours = null; }, () => { enCours = null; });
    return enCours;
  }
  // Mise à jour lente en arrière-plan (la page demande plus souvent quand elle est ouverte)
  setInterval(() => { if (data.jeton && Date.now() - maj > 60000) rafraichir(); }, 15000);
  if (data.jeton) setTimeout(() => rafraichir(true), 3000);

  async function suivreQr(a) {
    while (!a.fini && Date.now() - a.debut < 3 * 60000) {
      await new Promise(r => setTimeout(r, 2500));
      if (attente !== a) return;
      try {
        const r = await tuya.resultatQr(a.jeton, a.userCode);
        if (r && r.success && r.result && r.result.access_token) {
          const x = r.result;
          data.jeton = {
            endpoint: x.endpoint, access_token: x.access_token, refresh_token: x.refresh_token, uid: x.uid,
            expire: (r.t || Date.now()) + (x.expire_time || 7200) * 1000,
          };
          data.terminalId = x.terminal_id; data.userCode = a.userCode; data.compte = x.username || '';
          data.maisons = []; data.expiree = false; save();
          api = null; a.fini = true;
          await rafraichir(true);
          return;
        }
      } catch (e) { /* on réessaie */ }
    }
    if (!a.fini) { a.fini = true; a.erreur = 'Le code QR a expiré. Recommence.'; }
  }


  // ---- Kasa (local, sans nuage) ----
  // data.kasa = { compte: { email, mdp }, appareils: { id: { ip, nom, modele } } }
  data.kasa = Object.assign({ compte: null, appareils: {} }, data.kasa || {});
  const kIdent = () => data.kasa.compte;
  const kObjets = {};      // id -> client kasa.appareil
  const kEtat = {};        // id -> { on, lum, gradateur, enLigne, nom, modele, erreur, vu }
  let kBesoinCompte = false, kRecherche = false, kMaj = 0, kEnCours = null, kDernier = 0, kDerniereRecherche = 0;
  function kObjet(id) {
    const a = data.kasa.appareils[id];
    if (!kObjets[id]) kObjets[id] = kasa.appareil(a.ip, kIdent);
    else kObjets[id].ip = a.ip;
    return kObjets[id];
  }
  // si : état lu par kasa.appareil().lire() : { on, gradateur, lum, nom, modele, mac }
  function kLireInfo(id, si) {
    const e = kEtat[id] = kEtat[id] || {};
    e.enLigne = true; e.erreur = ''; e.vu = Date.now();
    e.verrou = false;
    e.gradateur = !!si.gradateur;
    // Juste après une commande, l'interrupteur fait un fondu : une lecture à ce moment-là donne une valeur
    // intermédiaire (ex. 12 % en montant vers 65 %). On garde ce qu'on vient de demander pendant 4 secondes.
    if (!e.cmdAt || Date.now() - e.cmdAt > 4000) {
      e.on = !!si.on;
      if (e.gradateur) e.lum = si.lum;
    }
    e.nom = si.nom || e.nom || 'Kasa'; e.modele = si.modele || e.modele || '';
    const a = data.kasa.appareils[id];
    if (a && (a.nom !== e.nom || a.modele !== e.modele)) { a.nom = e.nom; a.modele = e.modele; save(); }
    if (id === (a && a.ip) && si.mac) { kAjouter({ ip: a.ip, mac: si.mac }); save(); }
  }
  async function kLire(id) {
    try {
      const debut = Date.now(), si = await kObjet(id).lire();
      if (kEtat[id] && kEtat[id].cmdAt > debut) return;   // une commande est passée pendant la lecture : lecture périmée
      kLireInfo(id, si);
    } catch (e) {
      const st = kEtat[id] = kEtat[id] || {};
      st.erreur = e.message;
      if (e.code === 'AUTH') { kBesoinCompte = true; st.enLigne = true; st.verrou = true; } else { st.enLigne = false; st.verrou = false; }
      throw e;
    }
  }
  // Ajoute (ou met à jour l'adresse de) les appareils trouvés. La clé est l'adresse MAC (stable), sinon l'IP.
  const kMac = m => String(m || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  function kAjouter(trouve) {
    const apps = data.kasa.appareils;
    const id = kMac(trouve.mac) || trouve.ip;
    Object.keys(apps).forEach(k => {
      // Ajouté avant par son IP seulement : on le range sous sa MAC, en gardant le nom donné
      if (k !== id && k === trouve.ip && id !== trouve.ip) {
        apps[id] = apps[k]; delete apps[k]; delete kObjets[k];
        kEtat[id] = kEtat[k]; delete kEtat[k];
        if (data.noms[k]) { data.noms[id] = data.noms[k]; delete data.noms[k]; }
      }
    });
    const a = apps[id] = apps[id] || {};
    a.ip = trouve.ip; if (trouve.nom) a.nom = trouve.nom; if (trouve.modele) a.modele = trouve.modele;
    return id;
  }
  let kRecherchePromesse = null;
  function kChercher() {
    if (!kRecherchePromesse) kRecherchePromesse = kChercherVraiment().then(n => { kRecherchePromesse = null; return n; }, e => { kRecherchePromesse = null; throw e; });
    return kRecherchePromesse;
  }
  async function kChercherVraiment() {
    kRecherche = true; kDerniereRecherche = Date.now();
    try {
      let liste = await kasa.decouvrir(3000);
      // Rien trouvé par diffusion : on essaie chaque adresse du réseau (environ 20 secondes)
      if (!liste.length) {
        const connues = Object.keys(data.kasa.appareils).map(k => data.kasa.appareils[k].ip);
        liste = await kasa.scanner(connues);
      }
      liste.forEach(kAjouter);
      if (liste.length) save();
      await kRafraichir(true);
      return liste.length;
    } finally { kRecherche = false; }
  }
  function kRafraichir(force) {
    if (kEnCours) return kEnCours;
    if (!force && Date.now() - kDernier < 4000) return Promise.resolve();
    kDernier = Date.now();
    kEnCours = (async () => {
      const ids = Object.keys(data.kasa.appareils);
      kBesoinCompte = false;
      await Promise.all(ids.map(id => kLire(id).catch(() => {})));
      kMaj = Date.now();
      // Un appareil injoignable a peut-être changé d'adresse : on relance une recherche (au plus aux 10 minutes)
      if (ids.some(id => kEtat[id] && kEtat[id].enLigne === false) && Date.now() - kDerniereRecherche > 10 * 60000) kChercher().catch(() => {});
    })().then(() => { kEnCours = null; }, () => { kEnCours = null; });
    return kEnCours;
  }
  setInterval(() => { if (Object.keys(data.kasa.appareils).length && Date.now() - kMaj > 30000) kRafraichir(); }, 15000);
  // Au démarrage : on cherche les appareils Kasa du Wi-Fi (rien à configurer quand ça marche)
  setTimeout(() => { kChercher().catch(() => {}); }, 4000);
  function kListe() {
    return Object.keys(data.kasa.appareils).map(id => {
      const a = data.kasa.appareils[id], e = kEtat[id] || {};
      const nomOrigine = e.nom || a.nom || 'Kasa';
      return {
        id, ip: a.ip, modele: e.modele || a.modele || '', nomOrigine,
        nom: (data.noms[id] && data.noms[id]._) || nomOrigine,
        enLigne: e.enLigne !== false, pret: !!e.vu && !e.verrou, verrou: !!e.verrou,
        on: !!e.on, gradateur: !!e.gradateur, lum: typeof e.lum === 'number' ? e.lum : null, erreur: e.erreur || '',
      };
    });
  }
  async function kCommande(id, on, lum) {
    if (!data.kasa.appareils[id]) throw new Error('Appareil Kasa introuvable');
    const n = lum === undefined ? undefined : Math.max(1, Math.min(100, Math.round(+lum || 1)));
    const { reveil } = global.panneauPlugins || {}, reste = reveil ? reveil.minutesLumiere() : 0;
    if (reste && (on === false || n < LUM_MATIN)) {
      throw new Error('Le réveil garde la lumière allumée encore ' + (reste > 1 ? reste + ' minutes' : 'une minute'));
    }
    try {
      // Une deuxième chance si l'interrupteur était occupé (ex. encore en train de faire un fondu)
      await kObjet(id).regler(on, n).catch(e => {
        if (e.code === 'AUTH') throw e;
        return new Promise(r => setTimeout(r, 300)).then(() => kObjet(id).regler(on, n));
      });
    } catch (e) {
      if (e.code === 'AUTH') { kBesoinCompte = true; throw new Error('Entre le courriel et le mot de passe de ton compte Kasa (Lumières › Ajouter / Kasa)'); }
      throw new Error('L\'interrupteur ne répond pas (' + e.message + ')');
    }
    const st = kEtat[id] = kEtat[id] || {};
    st.cmdAt = Date.now();
    if (on !== undefined) st.on = !!on; else if (n !== undefined) st.on = true;
    if (n !== undefined) st.lum = n;
    setTimeout(() => kRafraichir(true), 4500);
    return { on: st.on, lum: st.lum };
  }

  function trouve(id, code) {
    const b = barres.find(x => x.id === id);
    const s = b && b.sorties.find(x => x.code === code);
    return { b, s };
  }

  // Pour les autres plugins (la caméra de la porte) : tout ce qui s'allume, sans rien demander aux appareils
  function lumieres() {
    const l = kListe().map(k => ({ genre: 'kasa', cle: 'kasa:' + k.id, id: k.id, nom: k.nom, on: k.on, enLigne: k.enLigne && k.pret }));
    barres.forEach(b => {
      const noms = data.noms[b.id] || {};
      b.sorties.forEach(s => l.push({ genre: 'prise', cle: b.id + ':' + s.code, id: b.id, code: s.code, on: s.on, enLigne: b.enLigne, nom: (noms[s.code] || nomParDefaut(s.code, b.sorties.length)) + ' (' + (noms._ || b.nom) + ')' }));
    });
    return l;
  }

  return {
    lumieres,
    relireKasa: () => kRafraichir(true),
    allumer(l, on) {
      const { kasaBasculer, basculer } = this.actions;
      return l.genre === 'kasa' ? kasaBasculer.run({ id: l.id, on }) : basculer.run({ id: l.id, code: l.code, on });
    },
    name: 'Prises',
    icon: '🔌',
    async status() {
      if (data.jeton) rafraichir();
      if (Object.keys(data.kasa.appareils).length) kRafraichir();
      return {
        configure: !!data.jeton, expiree: !!data.expiree, compte: data.compte || '', userCode: data.userCode || '',
        maj, erreur,
        kasa: kListe(), kasaBesoinCompte: kBesoinCompte, kasaRecherche: kRecherche,
        kasaCompte: data.kasa.compte ? data.kasa.compte.email : '',
        attente: attente ? { qr: attente.qr, fini: !!attente.fini, erreur: attente.erreur || '' } : null,
        barres: barres.map(b => ({
          id: b.id, nom: (data.noms[b.id] && data.noms[b.id]._) || b.nom, nomOrigine: b.nom, enLigne: b.enLigne,
          sorties: b.sorties.map(s => ({ code: s.code, on: s.on, nom: (data.noms[b.id] && data.noms[b.id][s.code]) || nomParDefaut(s.code, b.sorties.length) })),
        })),
      };
    },
    actions: {
      // Étape 1 : le code utilisateur de Smart Life -> code QR à scanner
      connexion: {
        label: 'Connecter Smart Life',
        run: async ({ userCode }) => {
          userCode = String(userCode || '').trim();
          if (!userCode) throw new Error('Entre le code utilisateur de l\'appli Smart Life');
          const r = await tuya.demanderQr(userCode);
          if (!r || !r.success || !r.result || !r.result.qrcode) {
            throw new Error((r && r.msg) ? 'Smart Life refuse : ' + r.msg + ' (vérifie le code utilisateur)' : 'Smart Life refuse ce code utilisateur');
          }
          attente = { jeton: r.result.qrcode, qr: tuya.texteQr(r.result.qrcode), userCode, debut: Date.now(), fini: false };
          suivreQr(attente).catch(() => {});
          return { qr: attente.qr };
        },
      },
      annulerConnexion: { label: 'Annuler', run: async () => { attente = null; return 'OK'; } },
      deconnecter: {
        label: 'Déconnecter',
        run: async () => {
          const c = client();
          if (c && data.terminalId) { try { await c.oublier(data.terminalId); } catch (e) {} }
          data.jeton = null; data.terminalId = null; data.maisons = []; data.expiree = false; save();
          api = null; barres = []; maj = 0; erreur = '';
          return 'Smart Life déconnecté du panneau';
        },
      },
      basculer: {
        label: 'Allumer / éteindre',
        run: async ({ id, code, on }) => {
          const c = client(); if (!c) throw new Error('Connecte d\'abord Smart Life');
          const t = trouve(id, code);
          if (!t.s) throw new Error('Prise introuvable');
          const valeur = on === undefined ? !t.s.on : !!on;
          await c.commander(id, [{ code, value: valeur }]);
          t.s.on = valeur;
          if (code === 'switch') t.b.sorties.forEach(s => { if (/^switch_\d+$/.test(s.code)) s.on = valeur; });
          setTimeout(() => rafraichir(true), 1500);
          return valeur;
        },
      },
      tout: {
        label: 'Toute la barre',
        run: async ({ id, on }) => {
          const c = client(); if (!c) throw new Error('Connecte d\'abord Smart Life');
          const b = barres.find(x => x.id === id);
          if (!b) throw new Error('Barre introuvable');
          const cmds = b.sorties.filter(s => s.code !== 'switch').map(s => ({ code: s.code, value: !!on }));
          await c.commander(id, cmds);
          b.sorties.forEach(s => { s.on = !!on; });
          setTimeout(() => rafraichir(true), 1500);
          return !!on;
        },
      },
      nommer: {
        label: 'Renommer',
        // { id, code, nom } pour un seul nom, ou { id, noms: { _: 'Barre', switch_1: 'Mac mini' } } pour tout d'un coup
        run: async ({ id, code, nom, noms }) => {
          if (!id) throw new Error('Barre introuvable');
          const liste = noms && typeof noms === 'object' ? noms : { [code || '_']: nom };
          data.noms[id] = data.noms[id] || {};
          Object.keys(liste).forEach(k => {
            const n = String(liste[k] || '').trim().slice(0, 40);
            if (n) data.noms[id][k] = n; else delete data.noms[id][k];
          });
          save();
          return 'OK';
        },
      },
      rafraichir: { label: 'Rafraîchir', run: async () => { await Promise.all([rafraichir(true), kRafraichir(true)]); return erreur || 'OK'; } },
      // ---- Kasa ----
      kasaChercher: {
        label: 'Chercher les appareils Kasa',
        run: async () => {
          const n = await kChercher();
          if (!n) throw new Error('Aucun appareil Kasa trouvé sur le réseau. Entre son adresse IP à la place.');
          return n + ' appareil' + (n > 1 ? 's' : '') + ' Kasa trouvé' + (n > 1 ? 's' : '');
        },
      },
      kasaAjouterIp: {
        label: 'Ajouter un appareil Kasa par adresse IP',
        run: async ({ ip }) => {
          ip = String(ip || '').trim();
          if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('Adresse IP invalide (ex. 192.168.2.45)');
          const essai = kasa.appareil(ip, kIdent);
          let si;
          try { si = await essai.lire(); } catch (e) {
            if (e.code === 'AUTH') {
              const id = kAjouter({ ip }); save(); kBesoinCompte = true;
              kEtat[id] = { enLigne: true, verrou: true };
              return 'Appareil trouvé. Entre maintenant le courriel et le mot de passe de ton compte Kasa.';
            }
            throw new Error('Rien ne répond à ' + ip + ' (' + e.message + ')');
          }
          const id = kAjouter({ ip, mac: si.mac, nom: si.nom, modele: si.modele }); save();
          kLireInfo(id, si);
          return (si.nom || 'Appareil Kasa') + ' ajouté ✓';
        },
      },
      kasaCompte: {
        label: 'Compte Kasa',
        run: async ({ email, mdp }) => {
          email = String(email || '').trim();
          if (!email) { data.kasa.compte = null; save(); return 'Compte Kasa retiré'; }
          data.kasa.compte = { email, mdp: String(mdp || '') }; save();
          Object.keys(kObjets).forEach(k => kObjets[k].oublierSession());
          // Une lecture lancée avant (avec l'ancien compte) peut être en cours : on l'attend, puis on relit pour vrai
          if (kEnCours) await kEnCours;
          await kRafraichir(true);
          if (kBesoinCompte) throw new Error('Kasa refuse ce courriel ou ce mot de passe');
          return 'Compte Kasa enregistré ✓';
        },
      },
      kasaBasculer: {
        label: 'Allumer / éteindre (Kasa)',
        run: async ({ id, on }) => {
          const e = kEtat[id] || {};
          return kCommande(id, on === undefined ? !e.on : !!on);
        },
      },
      kasaLum: { label: 'Intensité (Kasa)', run: async ({ id, lum }) => kCommande(id, undefined, lum) },
      kasaOublier: {
        label: 'Retirer un appareil Kasa',
        run: async ({ id }) => {
          delete data.kasa.appareils[id]; delete kObjets[id]; delete kEtat[id]; delete data.noms[id]; save();
          return 'Appareil retiré du panneau';
        },
      },
    },
  };
};
