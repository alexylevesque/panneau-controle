// Commissions > Essence : le prix de l'essence de toutes les stations du Québec, en direct.
// Source : Régie de l'énergie du Québec (regieessencequebec.ca), mis à jour aux 10 minutes, gratuit et sans clé.
// Les réglages (ville, type d'essence, alerte) et l'historique des prix vivent dans essence.json sur la tablette.
const fs = require('fs');
const path = require('path');
const https = require('https');
const tls = require('tls');
const zlib = require('zlib');

const FILE = path.join(__dirname, '..', '..', 'essence.json');
const PO_FILE = path.join(__dirname, '..', '..', 'pushover.json');
const SOURCE = 'https://regieessencequebec.ca/stations.geojson.gz';
const TYPES = { R: 'Régulier', S: 'Super', D: 'Diesel' };

// « Sainte-Victoire-de-Sorel » → « sainte victoire de sorel » (pour chercher sans se soucier des accents)
function cle(t) {
  return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\bst\b\.?/g, 'saint').replace(/\bste\b\.?/g, 'sainte').replace(/[^a-z0-9]+/g, ' ').trim();
}
function km(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180, x = (bLon - aLon) * r * Math.cos((aLat + bLat) / 2 * r), y = (bLat - aLat) * r;
  return 6371 * Math.sqrt(x * x + y * y);
}
function jour(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
// Les noms tout en majuscules (« SOREL-TRACY », « COUCHE-TARD INC ») deviennent lisibles
function joli(t) {
  t = String(t || '').trim();
  if (t !== t.toUpperCase()) return t;
  return t.toLowerCase().replace(/(^|[\s\-'(])([a-zà-ÿ])/g, (m, a, b) => a + b.toUpperCase());
}

// Le vieux Node de la tablette ne connaît pas l'autorité du certificat de la Régie (SSL.com, 2022) : on l'ajoute
// aux autorités habituelles. Le certificat du site reste vérifié normalement.
function autorites() {
  try {
    const extra = fs.readFileSync(path.join(__dirname, 'ca-ssl-com.pem'), 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
    return tls.rootCertificates.concat(extra);
  } catch (e) {
    console.error('[essence] certificats SSL.com illisibles : ' + e.message);   // on garde les autorités de Node
    return null;
  }
}
const CA = autorites();

function telecharger(url) {
  return new Promise((resolve, reject) => {
    const opts = { timeout: 20000, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 6.0.1) Panneau', 'Accept-Encoding': 'gzip' } };
    if (CA) opts.ca = CA;
    const req = https.get(url, opts, res => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('Régie : code ' + res.statusCode)); }
      const morceaux = []; res.on('data', c => morceaux.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(morceaux);
        // Le fichier est compressé (.gz) ; selon le serveur, il arrive compressé une ou deux fois
        const ouvrir = b => (b[0] === 0x1f && b[1] === 0x8b) ? zlib.gunzipSync(b) : b;
        try { resolve(JSON.parse(String(ouvrir(ouvrir(buf))))); } catch (e) { reject(new Error('Données de la Régie illisibles')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('La Régie ne répond pas')));
    req.on('error', reject);
  });
}

module.exports = (cfg) => {
  cfg = cfg || {};
  // Chez toi : Sorel-Tracy (comme la météo)
  const MAISON = { ville: cfg.ville || 'Sorel-Tracy', lat: cfg.latitude || 46.04, lon: cfg.longitude || -73.11 };

  let s = {};
  try { s = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) {}
  s.type = TYPES[s.type] ? s.type : 'R';
  s.plein = s.plein || 50;                 // litres pour « un plein »
  s.histo = s.histo || {};                 // { '2026-12-03': { min: 146.9, moy: 149.2, qc: 158.1 } }
  s.alerte = s.alerte || { actif: false, prix: 140, envoye: '' };
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(s)); } catch (e) {} };

  let stations = [], villes = {}, fsa = {}, maj = null, charge = 0, erreur = '', enCours = null;

  function lire(j) {
    const l = [], v = {}, f = {};
    (j.features || []).forEach((x, i) => {
      const p = x.properties || {}, c = (x.geometry && x.geometry.coordinates) || [];
      if (!c.length || (p.Status && p.Status !== 'En opération')) return;
      const prix = {};
      (p.Prices || []).forEach(q => {
        const k = q.GasType === 'Régulier' ? 'R' : q.GasType === 'Super' ? 'S' : q.GasType === 'Diesel' ? 'D' : '';
        const n = parseFloat(String(q.Price || '').replace(',', '.'));
        if (k && q.IsAvailable !== false && n > 50 && n < 400) prix[k] = n;
      });
      const adr = String(p.Address || ''), virg = adr.lastIndexOf(',');
      const ville = joli(virg > -1 ? adr.slice(virg + 1) : '');
      const marque = p.brand && p.brand !== 'null' && p.brand !== 'Aucun' && p.brand !== 'Indépendant' ? p.brand : '';
      const st = { id: i, nom: joli(p.Name), marque, rue: virg > -1 ? adr.slice(0, virg).trim() : adr, ville, cp: p.PostalCode || '',
        region: p.Region || '', lat: c[1], lon: c[0], prix };
      l.push(st);
      const k = cle(ville);
      if (k) {
        const e = v[k] || (v[k] = { nom: ville, lat: 0, lon: 0, n: 0, region: st.region, noms: {} });
        e.lat += st.lat; e.lon += st.lon; e.n++; e.noms[ville] = (e.noms[ville] || 0) + 1;
      }
      const z = String(st.cp).replace(/\s/g, '').slice(0, 3).toUpperCase();
      if (/^[A-Z]\d[A-Z]$/.test(z)) { const e = f[z] || (f[z] = { lat: 0, lon: 0, n: 0 }); e.lat += st.lat; e.lon += st.lon; e.n++; }
    });
    Object.keys(v).forEach(k => {
      const e = v[k]; e.lat /= e.n; e.lon /= e.n;
      // Le nom le plus souvent écrit, avec ses accents (« Sorel-Tracy » plutôt que « SOREL-TRACY »)
      e.nom = Object.keys(e.noms).sort((a, b) => (e.noms[b] - e.noms[a]) || ((b !== b.toUpperCase()) - (a !== a.toUpperCase())))[0];
      delete e.noms;
    });
    Object.keys(f).forEach(k => { f[k].lat /= f[k].n; f[k].lon /= f[k].n; });
    stations = l; villes = v; fsa = f;
    maj = (j.metadata && j.metadata.generated_at) || new Date().toISOString();
  }

  async function charger(force) {
    if (!force && stations.length && Date.now() - charge < 10 * 60 * 1000) return;
    if (enCours) return enCours;
    enCours = (async () => {
      try {
        const j = process.env.ESSENCE_FICHIER ? JSON.parse(fs.readFileSync(process.env.ESSENCE_FICHIER, 'utf8')) : await telecharger(SOURCE);
        lire(j); charge = Date.now(); erreur = '';
        noter();
      } catch (e) { erreur = e.message; charge = Date.now() - 8 * 60 * 1000; console.error('[essence] ' + e.message); }   // on réessaie dans 2 min
      enCours = null;
    })();
    return enCours;
  }

  // Les stations autour d'un point, triées par prix
  function autour(lat, lon, rayon, type) {
    return stations.map(st => Object.assign({}, st, { km: Math.round(km(lat, lon, st.lat, st.lon) * 10) / 10 }))
      .filter(st => st.km <= rayon && st.prix[type])
      .sort((a, b) => (a.prix[type] - b.prix[type]) || (a.km - b.km));
  }
  function moyenne(l, type) {
    const p = l.map(st => st.prix[type]).filter(x => x);
    return p.length ? Math.round(10 * p.reduce((a, b) => a + b, 0) / p.length) / 10 : null;
  }

  // Une fois par chargement : le prix du jour chez toi, gardé 60 jours (pour la tendance et le petit graphique)
  function noter() {
    const l = autour(MAISON.lat, MAISON.lon, 10, 'R');
    if (!l.length) return;
    const qc = moyenne(stations, 'R'), j = jour();
    const avant = s.histo[j];
    s.histo[j] = { min: l[0].prix.R, moy: moyenne(l, 'R'), qc };
    if (avant && avant.min < s.histo[j].min) s.histo[j].min = avant.min;  // le plus bas vu dans la journée
    const jours = Object.keys(s.histo).sort((a, b) => a.localeCompare(b));
    while (jours.length > 60) delete s.histo[jours.shift()];
    save();
    alerter(l[0]);
  }

  // Alerte sur l'iPhone quand l'essence passe sous ton prix (une fois par jour)
  function alerter(st) {
    const a = s.alerte;
    if (!a.actif || !st || st.prix.R > a.prix || a.envoye === jour()) return;
    let po = {}; try { po = JSON.parse(fs.readFileSync(PO_FILE, 'utf8')); } catch (e) {}
    if (!po.user || !po.token) return;
    a.envoye = jour(); save();
    const body = require('querystring').stringify({ token: po.token, user: po.user, device: 'iphone', title: '⛽ Essence pas chère',
      message: st.prix.R.toFixed(1).replace('.', ',') + ' ¢/L chez ' + (st.marque || st.nom) + ', ' + st.rue + ' (' + st.ville + ')', sound: 'pushover' });
    const req = https.request({ host: 'api.pushover.net', path: '/1/messages.json', method: 'POST', timeout: 10000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, res => res.resume());
    req.on('error', () => {}); req.on('timeout', () => req.destroy());
    req.end(body);
  }

  // Où chercher : une ville, un code postal (J3P) ou chez toi
  function lieu(q) {
    q = String(q || '').trim();
    if (!q) return { nom: MAISON.ville, lat: MAISON.lat, lon: MAISON.lon, maison: true };
    const z = q.replace(/\s/g, '').slice(0, 3).toUpperCase();
    if (/^[A-Z]\d[A-Z]/.test(z) && fsa[z]) return { nom: z, lat: fsa[z].lat, lon: fsa[z].lon };
    const k = cle(q);
    if (cle(MAISON.ville) === k) return { nom: MAISON.ville, lat: MAISON.lat, lon: MAISON.lon, maison: true };
    let v = villes[k];
    if (!v) { const t = suggestions(q)[0]; v = t && villes[cle(t.nom)]; }
    return v ? { nom: v.nom, lat: v.lat, lon: v.lon } : null;
  }
  function suggestions(q) {
    const k = cle(q); if (!k) return [];
    return Object.keys(villes).filter(x => x.indexOf(k) > -1)
      .sort((a, b) => ((b.indexOf(k) === 0) - (a.indexOf(k) === 0)) || (villes[b].n - villes[a].n))
      .slice(0, 8).map(x => ({ nom: villes[x].nom, region: villes[x].region, n: villes[x].n }));
  }

  function resultat(q, type) {
    type = TYPES[type] ? type : s.type;
    const o = lieu(q);
    if (!o) return { introuvable: q };
    // Assez de stations pour comparer : 10 km autour, plus loin à la campagne
    let rayon = 10, l = autour(o.lat, o.lon, rayon, type);
    while (l.length < 8 && rayon < 40) { rayon += 10; l = autour(o.lat, o.lon, rayon, type); }
    const prix = l.map(st => st.prix[type]);
    const histo = Object.keys(s.histo).sort((a, b) => a.localeCompare(b)).slice(-14).map(j => Object.assign({ jour: j }, s.histo[j]));
    return {
      lieu: o, type, rayon, maj, erreur,
      stations: l.slice(0, 40).map(st => ({ id: st.id, nom: st.nom, marque: st.marque, rue: st.rue, ville: st.ville, km: st.km, lat: st.lat, lon: st.lon, prix: st.prix })),
      min: prix.length ? prix[0] : null, max: prix.length ? prix[prix.length - 1] : null, moy: moyenne(l, type),
      qc: moyenne(stations, type), total: l.length, plein: s.plein, histo: o.maison && type === 'R' ? histo : [],
    };
  }

  // Premier chargement au démarrage, puis aux 30 min (pour l'historique et l'alerte, même si personne ne regarde)
  setTimeout(() => charger(), 3000);
  setInterval(() => charger(), 30 * 60 * 1000);

  return {
    name: 'Essence',
    icon: '⛽',
    async status() {
      await charger();
      const r = resultat('', s.type);
      // Résumé léger pour le widget de l'accueil
      const m = r.stations && r.stations[0];
      const h = r.histo || [], hier = h.length > 1 ? h[h.length - 2] : null;
      return { ville: MAISON.ville, type: s.type, maj, erreur, alerte: s.alerte, plein: s.plein,
        meilleur: m ? { prix: m.prix[s.type], marque: m.marque, nom: m.nom, rue: m.rue, km: m.km } : null,
        top: (r.stations || []).slice(0, 3).map(x => ({ prix: x.prix[s.type], marque: x.marque, nom: x.nom, rue: x.rue, km: x.km })),
        moy: r.moy, variation: hier && h[h.length - 1] ? Math.round(10 * (h[h.length - 1].min - hier.min)) / 10 : null, histo: h };
    },
    actions: {
      liste: { label: 'Prix autour', run: async (p) => { await charger(); return resultat(p.ville, p.type); } },
      chercher: { label: 'Chercher une ville', run: async (p) => { await charger(); return suggestions(p.q); } },
      reglages: { label: 'Réglages', run: async (p) => {
        if (TYPES[p.type]) s.type = p.type;
        if (p.plein > 0 && p.plein < 200) s.plein = Math.round(p.plein);
        if (p.alerte) {
          if (typeof p.alerte.actif === 'boolean') s.alerte.actif = p.alerte.actif;
          if (p.alerte.prix > 50 && p.alerte.prix < 400) { s.alerte.prix = Math.round(p.alerte.prix * 10) / 10; s.alerte.envoye = ''; }
        }
        save();
        if (s.alerte.actif) { const l = autour(MAISON.lat, MAISON.lon, 10, 'R'); alerter(l[0]); }
        return { type: s.type, plein: s.plein, alerte: s.alerte };
      } },
    },
  };
};
