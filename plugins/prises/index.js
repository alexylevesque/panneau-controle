// Maison > Prises : barres d'alimentation et prises intelligentes Geeni (et toute prise Tuya / Smart Life).
// Connexion une seule fois : on entre le « code utilisateur » de l'appli Smart Life, puis on scanne le code QR
// affiché sur le panneau avec l'appli. Ensuite chaque prise de chaque barre s'allume et s'éteint d'ici.
// La connexion et les noms donnés aux prises restent sur la tablette (prises.json, jamais dans le code).
// Compatible Node 13 (tablette Android 6) : pas de fetch, pas de « ?. ».
const fs = require('fs');
const path = require('path');
const tuya = require('./tuya');

const FILE = path.join(__dirname, '..', '..', 'prises.json');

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

  function trouve(id, code) {
    const b = barres.find(x => x.id === id);
    const s = b && b.sorties.find(x => x.code === code);
    return { b, s };
  }

  return {
    name: 'Prises',
    icon: '🔌',
    async status() {
      if (data.jeton) rafraichir();
      return {
        configure: !!data.jeton, expiree: !!data.expiree, compte: data.compte || '', userCode: data.userCode || '',
        maj, erreur,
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
      rafraichir: { label: 'Rafraîchir', run: async () => { await rafraichir(true); return erreur || 'OK'; } },
    },
  };
};
