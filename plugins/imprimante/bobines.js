// Inventaire des bobines de filament : couleur, marque, grammes qui restent, où elle est (fente de l'AMS ou en stock).
// L'AMS ne donne le % restant que pour les bobines Bambu à puce (RFID). Pour les autres, on part de ce que tu entres
// (neuve, à peu près la moitié, ou pesée sur une balance) et on enlève les grammes de chaque impression (lus dans le .3mf).
// Gardé dans imprimante-bobines.json.
const fs = require('fs');

const TYPES_EXT = 'Ext';
const hex = c => (String(c || '').match(/[0-9a-f]{6}/i) || [''])[0].toLowerCase();
function rgb(c) { const h = hex(c); return h ? [0, 2, 4].map(i => Number.parseInt(h.substr(i, 2), 16)) : null; }
function distance(a, b) {
  const x = rgb(a), y = rgb(b);
  if (!x || !y) return 999;
  return Math.sqrt((x[0] - y[0]) ** 2 + (x[1] - y[1]) ** 2 + (x[2] - y[2]) ** 2);
}
const memeCouleur = (a, b) => distance(a, b) < 60;
const memeType = (a, b) => String(a || '').toUpperCase().split(/[\s-]/)[0] === String(b || '').toUpperCase().split(/[\s-]/)[0];

// Nom de couleur en français, à peu près (pour les alertes : « PLA Noir »)
function nomCouleur(c) {
  const v = rgb(c);
  if (!v) return '';
  const [r, g, b] = v.map(x => x / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (l < 0.13) return 'Noir';
  if (l > 0.9 && s < 0.5) return 'Blanc';
  if (s < 0.15) return l < 0.35 ? 'Gris foncé' : l > 0.7 ? 'Gris pâle' : 'Gris';
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h < 15 || h >= 340) return l < 0.3 ? 'Bordeaux' : l > 0.75 ? 'Rose' : 'Rouge';
  if (h < 40) return l < 0.35 ? 'Brun' : l > 0.75 ? 'Beige' : 'Orange';
  if (h < 65) return l < 0.35 ? 'Olive' : 'Jaune';
  if (h < 160) return 'Vert';
  if (h < 195) return 'Turquoise';
  if (h < 255) return l < 0.3 ? 'Bleu marine' : 'Bleu';
  if (h < 290) return 'Mauve';
  return 'Rose';
}

module.exports = function inventaire(FICHIER, alerter) {
  let d = (() => { try { return JSON.parse(fs.readFileSync(FICHIER, 'utf8')); } catch (e) { return {}; } })();
  d.liste = d.liste || [];
  d.seuil = +d.seuil > 0 ? +d.seuil : 150;
  d.alertes = d.alertes || {};
  const sauver = () => { try { fs.writeFileSync(FICHIER, JSON.stringify(d)); } catch (e) {} };
  const nouvelId = () => 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const dansFente = f => d.liste.filter(b => b.fente === f)[0];
  const cle = b => String(b.type || '').toUpperCase() + '|' + nomCouleur(b.couleur);
  const nom = b => [b.type, nomCouleur(b.couleur)].filter(Boolean).join(' ') + (b.marque ? ' (' + b.marque + ')' : '');

  // Ce qui reste par sorte de filament (type + couleur), toutes bobines comptées : sert à l'alerte « à racheter »
  function groupes() {
    const g = {};
    d.liste.forEach(b => {
      const k = cle(b);
      g[k] = g[k] || { type: b.type, couleur: b.couleur, nomCouleur: nomCouleur(b.couleur), total: 0, n: 0, marque: b.marque || '' };
      g[k].total += Math.max(0, b.reste); g[k].n++;
    });
    return g;
  }
  function verifierAlertes() {
    const g = groupes();
    let change = false;
    Object.keys(g).forEach(k => {
      const x = g[k], bas = x.total < d.seuil;
      if (bas && !d.alertes[k]) {
        d.alertes[k] = Date.now(); change = true;
        alerter('🛒 Presque plus de ' + [x.type, x.nomCouleur].filter(Boolean).join(' ') + ' : il reste environ ' + Math.round(x.total) + ' g en tout. Pense à en racheter.');
      } else if (!bas && d.alertes[k]) { delete d.alertes[k]; change = true; }
    });
    Object.keys(d.alertes).forEach(k => { if (!g[k]) { delete d.alertes[k]; change = true; } });   // plus aucune bobine de ce filament
    return change;
  }

  // Appelé à chaque nouvelle info de l'AMS. trays : [{ fente, type, couleur, rfid, pct, poids, uuid }]
  function synchroniser(trays) {
    let change = false;
    trays.forEach(t => {
      if (t.fente === TYPES_EXT) return;   // la bobine externe garde un type même vide : on ne la suit pas toute seule
      if (!t.type) return;   // fente vide ou bobine pas encore réglée sur l'imprimante : on ne touche à rien
      let b = dansFente(t.fente);
      // On retient ce que l'AMS montrait quand la bobine a été placée (la couleur choisie à la main peut différer un peu)
      if (b && !b.ams) { b.ams = { type: t.type, couleur: t.couleur, uuid: t.uuid || '' }; change = true; }
      // Bobine changée ou enlevée : celle qu'on croyait là retourne en stock
      const ref = b && b.ams;
      if (b && ((t.uuid && ref.uuid && t.uuid !== ref.uuid) || !memeType(ref.type, t.type) || !memeCouleur(ref.couleur, t.couleur))) {
        b.fente = ''; delete b.ams; b = null; change = true;
      }
      if (!b) {   // une bobine en stock pareille qu'on vient de mettre dans l'AMS ? (la plus entamée d'abord)
        const cand = d.liste.filter(x => !x.fente && (t.uuid ? x.uuid === t.uuid : false)).concat(
          d.liste.filter(x => !x.fente && !(t.uuid && x.uuid) && memeType(x.type, t.type) && memeCouleur(x.couleur, t.couleur)).sort((x, y) => x.reste - y.reste));
        b = cand[0];
        if (b) { b.fente = t.fente; b.ams = { type: t.type, couleur: t.couleur, uuid: t.uuid || '' }; change = true; }
      }
      if (!b && t.rfid && t.pct !== undefined) {   // bobine Bambu à puce : on l'ajoute toute seule
        b = { id: nouvelId(), marque: 'Bambu Lab', type: t.type, couleur: t.couleur, poids: t.poids || 1000, reste: 0, fente: t.fente, uuid: t.uuid || '', ams: { type: t.type, couleur: t.couleur, uuid: t.uuid || '' }, ajout: Date.now() };
        d.liste.push(b); change = true;
      }
      if (!b) return;
      if (t.rfid && t.pct !== undefined) {   // la puce sait mieux que nous
        const poids = t.poids || b.poids || 1000, reste = Math.round(t.pct * poids / 100);
        if (b.reste !== reste || !b.rfid || b.poids !== poids) { b.reste = reste; b.poids = poids; b.rfid = true; change = true; }
        if (t.uuid && b.uuid !== t.uuid) { b.uuid = t.uuid; change = true; }
      }
    });
    if (verifierAlertes()) change = true;
    if (change) sauver();
  }

  // Fin d'impression : on enlève les grammes utilisés des bobines sans puce. utilise : [{ fente, type, couleur, g }]
  function deduire(utilise) {
    let change = false;
    (utilise || []).forEach(u => {
      if (!(u.g > 0)) return;
      let b = u.fente ? dansFente(u.fente) : null;
      if (!b && u.couleur) b = d.liste.filter(x => x.fente && memeType((x.ams || x).type, u.type) && memeCouleur((x.ams || x).couleur, u.couleur))[0];
      if (!b || b.rfid) return;   // bobine à puce : l'AMS donne déjà le vrai reste
      b.reste = Math.max(0, Math.round(b.reste - u.g)); b.maj = Date.now(); change = true;
    });
    if (verifierAlertes()) change = true;
    if (change) sauver();
  }

  function enregistrer(x) {
    const type = String(x.type || '').trim().toUpperCase().slice(0, 12);
    if (!type) throw new Error('Choisis le type de filament (PLA, PETG…)');
    const couleur = hex(x.couleur);
    if (!couleur) throw new Error('Choisis la couleur');
    const poids = Math.round(+x.poids || 1000);
    if (!(poids >= 100 && poids <= 10000)) throw new Error('Poids de la bobine invalide');
    const reste = Math.round(+x.reste);
    if (!(reste >= 0 && reste <= poids * 1.2)) throw new Error('Entre combien il reste sur la bobine');
    const fente = /^[A-D][1-4]$|^Ext$/.test(x.fente || '') ? x.fente : '';
    let b = x.id ? d.liste.filter(y => y.id === x.id)[0] : null;
    if (x.id && !b) throw new Error('Bobine introuvable');
    if (!b) { b = { id: nouvelId(), ajout: Date.now() }; d.liste.push(b); }
    if (fente) d.liste.forEach(y => { if (y !== b && y.fente === fente) { y.fente = ''; delete y.ams; } });   // une seule bobine par fente
    if (b.fente !== fente) delete b.ams;
    const resteChange = b.reste !== reste;
    Object.assign(b, { marque: String(x.marque || '').trim().slice(0, 30), type, couleur: '#' + couleur, poids, reste, fente, maj: Date.now() });
    if (resteChange && b.rfid) delete b.rfid;   // tu as corrigé à la main : on te croit
    verifierAlertes(); sauver();
    return b;
  }
  function supprimer(id) {
    const n = d.liste.length;
    d.liste = d.liste.filter(b => b.id !== id);
    if (d.liste.length === n) throw new Error('Bobine introuvable');
    verifierAlertes(); sauver();
    return 'OK';
  }
  function seuil(g) {
    g = Math.round(+g);
    if (!(g >= 20 && g <= 1000)) throw new Error('Seuil invalide');
    d.seuil = g; d.alertes = {}; verifierAlertes(); sauver();
    return g;
  }

  // Pour l'écran. enCours : { fente: grammes déjà utilisés par l'impression en cours } (pas encore enlevés)
  function statut(trays, enCours) {
    enCours = enCours || {};
    const liste = d.liste.map(b => {
      const live = b.rfid ? b.reste : Math.max(0, b.reste - (b.fente && enCours[b.fente] || 0));
      return { id: b.id, marque: b.marque || '', type: b.type, couleur: b.couleur, nomCouleur: nomCouleur(b.couleur), poids: b.poids,
        reste: Math.round(live), pct: Math.max(0, Math.min(100, Math.round(live * 100 / (b.poids || 1000)))), fente: b.fente || '', rfid: !!b.rfid };
    }).sort((a, b) => (a.fente ? 0 : 1) - (b.fente ? 0 : 1) || (a.fente < b.fente ? -1 : a.fente > b.fente ? 1 : 0) || a.reste - b.reste);
    const g = groupes();
    const aRacheter = Object.keys(g).filter(k => g[k].total < d.seuil).map(k => ({ type: g[k].type, couleur: g[k].couleur, nomCouleur: g[k].nomCouleur, total: Math.round(g[k].total) }));
    const inconnues = (trays || []).filter(t => t.type && t.fente !== TYPES_EXT && !dansFente(t.fente)).map(t => ({ fente: t.fente, type: t.type, couleur: t.couleur }));
    return { seuil: d.seuil, liste, aRacheter, inconnues };
  }
  // Reste d'une fente (pour « Assez de filament ? » et l'affichage de l'AMS), en grammes
  function resteFente(fente, enCours) {
    const b = dansFente(fente);
    if (!b) return undefined;
    return { g: b.rfid ? b.reste : Math.max(0, b.reste - ((enCours || {})[fente] || 0)), poids: b.poids || 1000 };
  }

  return { synchroniser, deduire, enregistrer, supprimer, seuil, statut, resteFente, nom };
};
module.exports.nomCouleur = nomCouleur;
