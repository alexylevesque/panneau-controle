// Imprimante 3D Bambu Lab : le panneau lui parle directement sur le Wi-Fi (MQTT sécurisé, port 8883).
// Rien à installer : petit client MQTT maison. Les réglages (IP, n° de série, code d'accès)
// sont entrés sur la tablette et gardés dans imprimante.json (jamais dans le code).
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const https = require('https');
const qs = require('querystring');

const FILE = path.join(__dirname, '..', '..', 'imprimante.json');
const SURV_FILE = path.join(__dirname, '..', '..', 'imprimante-ia.json');
const CONSO_FILE = path.join(__dirname, '..', '..', 'imprimante-filament.json');
const { analyser, expliquer } = require('./spaghetti');
const { filamentPrevu } = require('./fichier');
const annonce = require('./annonce');
const PRIX_FILE = path.join(__dirname, '..', '..', 'imprimante-prix.json');
const PO_FILE = path.join(__dirname, '..', '..', 'pushover.json');
const BOBINES_FILE = path.join(__dirname, '..', '..', 'imprimante-bobines.json');
const inventaire = require('./bobines');

module.exports = () => {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) {}

  let sock = null, buf = Buffer.alloc(0), connecte = false, erreur = '', etat = {}, vuA = 0;
  let ping = null, pushall = null, relance = null, seq = 1;
  const attente = [];   // réponses attendues aux commandes (pause, arrêt…)

  // ---- Petit client MQTT 3.1.1 ----
  function longueur(n) {
    const o = [];
    do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; o.push(b); } while (n > 0);
    return Buffer.from(o);
  }
  function chaine(s) { const b = Buffer.from(s, 'utf8'); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); }
  function paquet(type, corps) { return Buffer.concat([Buffer.from([type]), longueur(corps.length), corps]); }
  function envoyer(objet) {
    if (!sock || !connecte) throw new Error('Imprimante pas connectée');
    sock.write(paquet(0x30, Buffer.concat([chaine('device/' + cfg.serie + '/request'), Buffer.from(JSON.stringify(objet))])));
  }

  function fusion(a, b) {   // l'imprimante n'envoie souvent que ce qui a changé
    for (const k in b) {
      if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) fusion(a[k], b[k]);
      else a[k] = b[k];
    }
  }

  function message(texte) {
    let j; try { j = JSON.parse(texte); } catch (e) { return; }
    vuA = Date.now();
    const p = j.print;
    if (!p) return;
    if (p.command && p.command !== 'push_status' && p.result) {
      for (let i = attente.length - 1; i >= 0; i--) if (attente[i].cmd === p.command) { attente[i].fin(p); attente.splice(i, 1); }
    }
    if (p.command !== 'push_status') return;
    const avant = etat.gcode_state;
    fusion(etat, p);
    suivreFilament(avant, etat.gcode_state);
    if (etat.ams && etat.ams.ams) inv.synchroniser(fentes());
    alerte(avant, etat.gcode_state);
    parler(avant, etat.gcode_state);
    alerteFilament();
  }

  function lire(d) {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      let mult = 1, lg = 0, i = 1, b;
      do { if (i >= buf.length) return; b = buf[i++]; lg += (b & 127) * mult; mult *= 128; } while (b & 128);
      if (buf.length < i + lg) return;
      const tete = buf[0], type = tete >> 4, corps = buf.slice(i, i + lg);
      buf = buf.slice(i + lg);
      if (type === 2) {             // CONNACK
        if (corps[1] === 0) {
          connecte = true; erreur = ''; sock.setTimeout(0);
          sock.write(paquet(0x82, Buffer.concat([Buffer.from([0, 1]), chaine('device/' + cfg.serie + '/report'), Buffer.from([0])])));
          demanderTout();
        } else {
          erreur = corps[1] === 4 || corps[1] === 5 ? 'Code d\'accès ou numéro de série refusé' : 'Connexion refusée (' + corps[1] + ')';
          sock.destroy();
        }
      } else if (type === 3) {      // PUBLISH
        const tl = corps.readUInt16BE(0);
        const qos = (tete >> 1) & 3;
        message(corps.slice(2 + tl + (qos ? 2 : 0)).toString('utf8'));
      }
    }
  }

  function demanderTout() {
    try { envoyer({ pushing: { sequence_id: String(seq++), command: 'pushall', version: 1, push_target: 1 } }); } catch (e) {}
  }

  function arreterConnexion() {
    clearInterval(ping); clearInterval(pushall); clearTimeout(relance);
    if (sock) { sock.removeAllListeners(); sock.on('error', () => {}); sock.destroy(); }
    sock = null; connecte = false; buf = Buffer.alloc(0);
  }

  function connecter() {
    arreterConnexion();
    if (!cfg.ip || !cfg.serie || !cfg.code) return;
    const s = sock = tls.connect({ host: cfg.ip, port: 8883, rejectUnauthorized: false, timeout: 10000 }, () => {
      const corps = Buffer.concat([chaine('MQTT'), Buffer.from([4, 0xC2, 0, 60]),
        chaine('panneau-' + Math.random().toString(16).slice(2, 8)), chaine('bblp'), chaine(cfg.code)]);
      s.write(paquet(0x10, corps));
    });
    s.on('data', lire);
    s.on('timeout', () => { erreur = erreur || 'L\'imprimante ne répond pas (allumée ? bonne IP ?)'; s.destroy(); });
    s.on('error', e => { erreur = /ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT|ENETUNREACH/.test(e.code || '') ? 'L\'imprimante ne répond pas (allumée ? bonne IP ?)' : e.message; });
    s.on('close', () => {
      if (sock !== s) return;
      connecte = false; clearInterval(ping); clearInterval(pushall);
      relance = setTimeout(connecter, 10000);
    });
    ping = setInterval(() => { if (connecte) s.write(Buffer.from([0xC0, 0])); }, 30000);
    pushall = setInterval(demanderTout, 5 * 60000);   // l'état complet de temps en temps
  }

  // ---- Caméra (P1S, P1P, A1) : flux d'images JPEG sur le port 6000, ouvert seulement quand on la regarde ----
  let camSock = null, camBuf = Buffer.alloc(0), image = null, imageA = 0, demandeA = 0, camErreur = '';
  function camera() {
    if (camSock || !cfg.ip || !cfg.code) return;
    const s = camSock = tls.connect({ host: cfg.ip, port: 6000, rejectUnauthorized: false, timeout: 10000 }, () => {
      const auth = Buffer.alloc(80);
      auth.writeUInt32LE(0x40, 0); auth.writeUInt32LE(0x3000, 4);
      auth.write('bblp', 16, 32, 'ascii'); auth.write(cfg.code, 48, 32, 'ascii');
      s.write(auth);
    });
    s.on('data', d => {
      camErreur = '';
      camBuf = Buffer.concat([camBuf, d]);
      while (camBuf.length >= 16) {
        const taille = camBuf.readUInt32LE(0);
        if (taille > 5e6) { camBuf = Buffer.alloc(0); break; }
        if (camBuf.length < 16 + taille) break;
        const img = camBuf.slice(16, 16 + taille);
        camBuf = camBuf.slice(16 + taille);
        if (img[0] === 0xFF && img[1] === 0xD8) { image = img; imageA = Date.now(); }
      }
      if (Date.now() - demandeA > 20000) s.destroy();   // plus personne ne regarde
    });
    s.on('timeout', () => { camErreur = 'La caméra ne répond pas'; s.destroy(); });
    s.on('error', e => { camErreur = 'Caméra : ' + (e.code || e.message); });
    s.on('close', () => { if (camSock === s) { camSock = null; camBuf = Buffer.alloc(0); } });
  }

  // ---- Filament utilisé par impression, en % de la bobine ----
  // L'imprimante donne le niveau des bobines Bambu (puce RFID) en %. On note le niveau au début de l'impression
  // et on compare avec le niveau actuel des bobines qui ont servi. Gardé dans imprimante-filament.json.
  let fil = (() => { try { return JSON.parse(fs.readFileSync(CONSO_FILE, 'utf8')); } catch (e) { return {}; } })();
  fil.historique = fil.historique || [];
  if (fil.enCours) delete fil.enCours.cherche;
  const sauverFil = () => { try { fs.writeFileSync(CONSO_FILE, JSON.stringify(fil)); } catch (e) {} };
  const ACTIFS = ['RUNNING', 'PAUSE', 'PREPARE'];
  function bobines() {
    const b = {}, e = etat;
    ((e.ams && e.ams.ams) || []).forEach((u, n) => (u.tray || []).forEach(t => {
      b[String(n * 4 + +t.id)] = { fente: 'ABCD'.charAt(n) + (+t.id + 1), type: t.tray_type || '', couleur: couleur(t.tray_color),
        reste: t.remain !== undefined && +t.remain >= 0 && puce(t) ? +t.remain : undefined, poids: +t.tray_weight || 0, puce: puce(t) };
    }));
    if (e.vt_tray) b['254'] = { fente: 'Ext', type: e.vt_tray.tray_type || '', couleur: couleur(e.vt_tray.tray_color), reste: undefined, poids: 0 };
    return b;
  }
  // ---- Inventaire des bobines (bobines.js) ----
  // Une puce RFID Bambu a un identifiant ; les autres bobines ont des zéros : leur « remain » ne veut rien dire.
  const puce = t => /[1-9a-f]/i.test(String(t.tray_uuid || '')) || /[1-9a-f]/i.test(String(t.tag_uid || ''));
  function fentes() {
    const l = [];
    ((etat.ams && etat.ams.ams) || []).forEach((u, n) => (u.tray || []).forEach(t => {
      const rfid = puce(t);
      l.push({ fente: 'ABCD'.charAt(n) + (+t.id + 1), type: t.tray_type || '', couleur: couleur(t.tray_color), rfid,
        uuid: rfid ? String(t.tray_uuid || t.tag_uid) : '', pct: rfid && t.remain !== undefined && +t.remain >= 0 ? +t.remain : undefined, poids: +t.tray_weight || 0 });
    }));
    return l;
  }
  const inv = inventaire(BOBINES_FILE, texte => pushover(texte));
  function gEnCours() {   // grammes déjà utilisés par l'impression en cours, par fente (pas encore enlevés de l'inventaire)
    const c = fil.enCours, r = {};
    if (!c || ACTIFS.indexOf(etat.gcode_state) < 0) return r;
    usage(c).forEach(u => { if (u.fente && u.g > 0) r[u.fente] = (r[u.fente] || 0) + u.g; });
    return r;
  }
  function resteInventaire(fente, enCours) {   // { pct, g, poids } d'après l'inventaire, pour une bobine sans puce
    const x = inv.resteFente(fente, enCours);
    return x && { g: Math.round(x.g), poids: x.poids, pct: Math.max(0, Math.min(100, Math.round(x.g * 100 / x.poids))) };
  }
  const arrondi = x => (x < 10 ? Math.round(x * 10) / 10 : Math.round(x));
  // Part de l'impression faite : 1 à la fin, sinon le % de progression (une impression arrêtée n'a pas tout utilisé)
  const fraction = c => (c.fraction !== undefined ? c.fraction : Math.max(0, Math.min(1, (+etat.mc_percent || 0) / 100)));
  function usage(c) {
    const b = bobines();
    const res = Object.keys(c.utilises || {}).map(id => {
      const x = Object.assign({}, (c.info || {})[id], b[id] && b[id].reste !== undefined ? { reste: b[id].reste } : {}), d = c.debut[id];
      const pct = d !== undefined && x.reste !== undefined ? Math.max(0, d - x.reste) : undefined;
      return { fente: x.fente || '?', type: x.type || '', couleur: x.couleur || '', pct, poids: x.poids || 0 };
    });
    // Filament prévu par le trancheur (lu dans le fichier .3mf) : plus précis, et marche aussi sans bobine Bambu
    const prevus = (c.prevu && c.prevu.filaments || []).slice();
    if (prevus.length) {
      res.forEach(r => {
        let k = prevus.findIndex(f => f.couleur && r.couleur && f.couleur === r.couleur.toLowerCase());
        if (k < 0) k = prevus.findIndex(f => f.type && f.type === r.type);
        if (k < 0 && res.length === 1) k = 0;
        if (k > -1) r.prevuG = prevus.splice(k, 1)[0].g;
      });
      prevus.forEach(f => res.push({ fente: '', type: f.type, couleur: f.couleur, prevuG: f.g, poids: 0 }));
      const part = fraction(c);
      res.forEach(r => {
        if (r.prevuG === undefined) return;
        r.g = Math.round(r.prevuG * part);
        r.pct = arrondi(r.prevuG * part * 100 / (r.poids || 1000));
      });
    }
    return res.map(r => {
      let g = r.g;
      if (g === undefined && r.pct !== undefined && r.poids) g = Math.round(r.pct * r.poids / 100);
      return { fente: r.fente, type: r.type, couleur: r.couleur, pct: r.pct, g };
    });
  }
  // Va chercher le fichier d'impression sur la carte SD (quelques essais : il peut arriver après le début)
  async function chercherPrevu(c, essai) {
    if (c.prevu || c.cherche || !cfg.ip || !cfg.code) return;
    c.cherche = true;
    try {
      c.prevu = await filamentPrevu({ ip: cfg.ip, code: cfg.code, gcodeFile: etat.gcode_file, tache: c.fichier });
      c.prevuErreur = ''; sauverFil();
    } catch (e) {
      c.prevuErreur = e.message;
      console.error('[imprimante] filament prévu : ' + e.message);
      if ((essai || 0) < 3) setTimeout(() => { if (fil.enCours === c) chercherPrevu(c, (essai || 0) + 1).catch(() => {}); }, 60000);
    } finally { c.cherche = false; }
  }
  function filamentStatut() {
    const c = fil.enCours, d = fil.derniere;
    if (c) return { enCours: true, bobines: usage(c), prevu: c.prevu ? c.prevu.total : undefined, erreur: c.prevuErreur || '' };
    if (d) return { enCours: false, fichier: d.fichier, fin: d.fin, bobines: d.bobines };
    return null;
  }
  function cleIA() { try { return !!JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'ia.json'), 'utf8')).cle; } catch (x) { return false; } }
  // ---- Coût de chaque impression : filament ($/kg) + électricité ($/kWh). Prix réglables, gardés dans imprimante-prix.json ----
  // La P1S tire environ 120 W en moyenne pendant une impression (plateau chaud + moteurs + ventilos).
  const KWH_PAR_H = 0.12;
  const prix = () => { let p = {}; try { p = JSON.parse(fs.readFileSync(PRIX_FILE, 'utf8')); } catch (e) {} return { kg: +p.kg > 0 ? +p.kg : 27, kwh: +p.kwh > 0 ? +p.kwh : 0.08 }; };
  const cent = x => Math.round(x * 100) / 100;
  function cout(h, p) {
    const g = (h.bobines || []).reduce((a, x) => a + (x.g || 0), 0);
    const kwh = h.debut && h.fin && h.fin > h.debut ? (h.fin - h.debut) / 3600e3 * KWH_PAR_H : 0;
    return { g, kwh, filament: g / 1000 * p.kg, elec: kwh * p.kwh };
  }
  function avecCout(h, p) {
    const c = cout(h, p);
    return Object.assign({}, h, { cout: { total: cent(c.filament + c.elec), filament: cent(c.filament), elec: cent(c.elec) } });
  }
  function stats() {   // totaux de filament et de $ : ce mois-ci et depuis le début
    const p = prix(), z = () => ({ n: 0, g: 0, kwh: 0, filament: 0, elec: 0 });
    const t = { mois: z(), tout: z() }, d = new Date(), debutMois = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    fil.historique.forEach(h => {
      const c = cout(h, p);
      [t.tout].concat(h.fin >= debutMois ? [t.mois] : []).forEach(x => { x.n++; x.g += c.g; x.kwh += c.kwh; x.filament += c.filament; x.elec += c.elec; });
    });
    [t.mois, t.tout].forEach(x => { x.filament = cent(x.filament); x.elec = cent(x.elec); x.total = cent(x.filament + x.elec); x.kwh = Math.round(x.kwh * 10) / 10; });
    t.prix = p;
    return t;
  }
  function suivreFilament(avant, apres) {
    const nom = etat.subtask_name || '';
    let c = fil.enCours;
    if (ACTIFS.indexOf(apres) > -1 && (!c || c.fichier !== nom)) {   // nouvelle impression
      c = fil.enCours = { fichier: nom, debutA: Date.now(), debut: {}, utilises: {} };
      sauverFil();
    }
    if (!c) return;
    if (apres === 'RUNNING') chercherPrevu(c).catch(() => {});
    const b = bobines();
    let change = false;
    c.info = c.info || {};
    for (const id in b) {
      if (b[id].reste !== undefined && c.debut[id] === undefined) { c.debut[id] = b[id].reste; change = true; }
      if (b[id].type && !(c.info[id] && c.info[id].type)) { c.info[id] = b[id]; change = true; }   // nom, couleur, poids de la bobine
    }
    const now = etat.ams && etat.ams.tray_now;
    if (ACTIFS.indexOf(apres) > -1 && now && now !== '255' && !c.utilises[now]) { c.utilises[now] = true; change = true; }
    if ((apres === 'FINISH' || apres === 'FAILED') && ACTIFS.indexOf(avant) > -1) {
      c.fraction = apres === 'FINISH' ? 1 : fraction(c);
      fil.historique.unshift({ fichier: c.fichier, debut: c.debutA, fin: Date.now(), etat: apres, bobines: usage(c), prevu: c.prevu ? c.prevu.total : undefined });
      fil.historique = fil.historique.slice(0, 300);
      fil.derniere = fil.historique[0]; delete fil.enCours; change = true;
      inv.deduire(fil.derniere.bobines);
    }
    if (change) sauverFil();
  }
  // ---- « Assez de filament ? » : ce qu'il reste à imprimer (d'après le fichier) contre ce qu'il reste sur la bobine ----
  // Le reste des bobines Bambu (puce) est en % : on le change en grammes avec le poids de la bobine (1 kg si inconnu).
  // Une 2e bobine pareille dans l'AMS compte comme secours (l'AMS change tout seul quand la 1re est vide).
  function assezFilament() {
    const c = fil.enCours;
    if (!c || !c.prevu || !(c.prevu.filaments || []).length || ACTIFS.indexOf(etat.gcode_state) < 0) return null;
    const b = bobines(), part = fraction(c), pris = {}, prevus = c.prevu.filaments, utilises = c.utilises || {}, ec = gEnCours();
    for (const id in b) {   // bobine sans puce : on prend le reste de l'inventaire
      if (b[id].reste !== undefined && b[id].puce) continue;
      const x = resteInventaire(b[id].fente, ec);
      if (x) { b[id].reste = x.g * 100 / x.poids; b[id].poids = x.poids; }
    }
    const coul = x => String(x || '').toLowerCase();
    const lignes = prevus.map(f => {
      const besoin = Math.max(0, Math.round(f.g * (1 - part)));
      const libres = Object.keys(b).filter(id => !pris[id] && b[id].type);
      let ids = libres.filter(id => coul(b[id].couleur) === coul(f.couleur) && (!f.type || b[id].type === f.type));
      if (!ids.length) ids = libres.filter(id => coul(b[id].couleur) === coul(f.couleur));
      if (!ids.length && prevus.length === 1) {   // une seule couleur : c'est la bobine qui imprime
        const now = etat.ams && etat.ams.tray_now;
        ids = Object.keys(utilises).filter(id => b[id]).concat(now && b[now] ? [now] : []).filter((x, i, a) => a.indexOf(x) === i);
      }
      ids.sort((x, y) => (utilises[y] ? 1 : 0) - (utilises[x] ? 1 : 0));
      ids.forEach(id => (pris[id] = true));
      const l = { type: f.type || '', couleur: f.couleur || '', besoin, fente: ids.length ? b[ids[0]].fente : '', secours: ids.slice(1).map(id => b[id].fente) };
      const connus = ids.filter(id => b[id].reste !== undefined);
      if (!ids.length || b[ids[0]].reste === undefined) { l.etat = 'inconnu'; return l; }
      l.dispo = Math.round(connus.reduce((a, id) => a + b[id].reste * (b[id].poids || 1000) / 100, 0));
      const marge = Math.max(5, besoin * 0.1);   // le % de la bobine est une estimation : on garde une marge
      l.etat = l.dispo >= besoin + marge ? 'ok' : l.dispo >= besoin ? 'juste' : 'non';
      if (l.etat === 'non') l.manque = besoin - l.dispo;
      return l;
    });
    const ordre = ['non', 'juste', 'inconnu', 'ok'];
    return { lignes, etat: ordre.filter(e => lignes.some(l => l.etat === e))[0] || 'ok' };
  }
  function alerteFilament() {   // une seule alerte par impression
    const c = fil.enCours;
    if (!c || c.alerteFil || etat.gcode_state !== 'RUNNING') return;
    const a = assezFilament();
    if (!a || a.etat !== 'non') return;
    c.alerteFil = true; sauverFil();
    const l = a.lignes.filter(x => x.etat === 'non')[0];
    pushover('🧵 Pas assez de filament pour finir ' + (etat.subtask_name || 'ton impression') + ' : il manque environ ' + l.manque + ' g sur la bobine ' + l.fente + '. Prépare une autre bobine.');
    annonce.annoncer('Attention, il va manquer environ ' + l.manque + ' grammes de filament pour finir ton impression 3D. Prépare une autre bobine.');
  }

  function texteConso() {
    const u = (fil.derniere && fil.derniere.bobines || []).filter(x => x.pct !== undefined);
    return u.length ? ' (' + u.map(x => x.pct + ' % de la bobine ' + x.fente).join(', ') + ')' : '';
  }

  // ---- Alerte sur l'iPhone quand l'impression finit ou bloque (Pushover, si configuré) ----
  function alerte(avant, apres) {
    if (!avant || avant === apres) return;
    const nom = etat.subtask_name || 'ton impression';
    let texte = '';
    if (apres === 'FINISH' && (avant === 'RUNNING' || avant === 'PAUSE')) texte = '✅ Impression terminée : ' + nom + texteConso();
    else if (apres === 'FAILED') texte = '❌ Impression arrêtée : ' + nom;
    else if (apres === 'PAUSE' && avant === 'RUNNING' && etat.print_error) texte = '⏸️ L\'imprimante s\'est mise en pause (' + nom + ')';
    if (texte) pushover(texte);
  }
  // ---- Pablo le dit tout haut ----
  // Le code d'erreur arrive parfois juste après le changement d'état : on attend un peu pour dire la bonne cause.
  const ATTENDRE_CAUSE = 3000, COMMANDE_RECENTE = 30000;
  let commandeA = 0;   // dernière pause ou dernier arrêt demandé par le panneau
  function parler(avant, apres) {
    if (avant === apres || !['PREPARE', 'RUNNING', 'PAUSE'].includes(avant) || !['FINISH', 'FAILED', 'PAUSE'].includes(apres)) return;
    const voulu = Date.now() - commandeA < COMMANDE_RECENTE;
    setTimeout(() => {
      if (etat.gcode_state === apres) annonce.annoncer(annonce.phrase(apres, etat.print_error ? code32(etat.print_error) : '', voulu));
    }, ATTENDRE_CAUSE);
  }
  function pushover(texte) {
    let po = {}; try { po = JSON.parse(fs.readFileSync(PO_FILE, 'utf8')); } catch (e) {}
    if (!po.user || !po.token) return;
    const body = qs.stringify({ token: po.token, user: po.user, title: 'Imprimante 3D', message: texte });
    const req = https.request({ host: 'api.pushover.net', path: '/1/messages.json', method: 'POST', timeout: 10000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, r => r.resume());
    req.on('error', () => {}); req.on('timeout', () => req.destroy());
    req.end(body);
  }

  // Envoie une commande et attend la réponse de l'imprimante (3 s au plus)
  function commande(objet, nomCmd) {
    return new Promise((resolve, reject) => {
      envoyer(objet);
      const t = setTimeout(() => { for (let i = 0; i < attente.length; i++) if (attente[i].cmd === nomCmd) attente.splice(i, 1); resolve('Envoyé'); }, 3000);
      attente.push({ cmd: nomCmd, fin: p => {
        clearTimeout(t);
        if (p.result === 'success' || p.result === 'SUCCESS') resolve('OK');
        else reject(new Error(/auth|verify|permission/i.test(String(p.reason || p.result))
          ? 'L\'imprimante refuse : active le Mode développeur sur son écran' : 'L\'imprimante refuse (' + (p.reason || p.result) + ')'));
      } });
    });
  }
  const action = cmd => {
    if (cmd !== 'resume') commandeA = Date.now();
    return commande({ print: { sequence_id: String(seq++), command: cmd, param: '' } }, cmd);
  };

  connecter();

  // ---- Surveillance IA : Gemini regarde la caméra pendant l'impression et met en pause si ça rate ----
  // Un modèle « lite » regarde aux quelques minutes ; s'il voit un problème, le meilleur modèle regarde une 2e image
  // 20 s plus tard. On met en pause seulement si les deux sont d'accord (la pause se reprend, rien n'est perdu).
  const INTERVALLE = 3 * 60000, CONFIRMER_APRES = 20000, SEUIL = 60;
  let surv = Object.assign({ actif: true }, (() => { try { return JSON.parse(fs.readFileSync(SURV_FILE, 'utf8')); } catch (e) { return {}; } })());
  let verifA = 0, verifEnCours = false, derniere = null, pauseIA = null, survErreur = '', repriseA = 0, tacheVue = '';
  surv.journal = surv.journal || [];
  surv.journal.forEach(j => delete j.explique);
  const images = {};   // photos des dernières vérifications (en mémoire seulement)
  const sauverSurv = () => { try { fs.writeFileSync(SURV_FILE, JSON.stringify({ actif: surv.actif, journal: surv.journal })); } catch (e) {} };
  function noter(r, img, manuel, pause) {   // historique des vérifications de l'IA
    const x = { heure: r.heure, etat: r.etat, raison: r.raison, confiance: r.confiance, fichier: etat.subtask_name || '', couche: +etat.layer_num || 0, manuel: !!manuel, pause: !!pause };
    surv.journal.unshift(x); surv.journal = surv.journal.slice(0, 100);
    images[x.heure] = img;
    Object.keys(images).sort((a, b) => b - a).slice(30).forEach(k => delete images[k]);
    sauverSurv();
    return x;
  }
  // Ce que l'imprimante dit au moment du raté, pour que Gemini explique la cause
  function contexte() {
    const e = etat, b = bobines(), now = e.ams && e.ams.tray_now, hu = ((e.ams && e.ams.ams) || [])[0] || {};
    const VIT = { 1: 'silent (50%)', 2: 'standard (100%)', 3: 'sport (124%)', 4: 'ludicrous (166%)' };
    const l = ['File: ' + (e.subtask_name || '?'), 'Progress: ' + (e.mc_percent || 0) + '%, layer ' + (e.layer_num || 0) + ' of ' + (e.total_layer_num || '?')];
    if (now && b[now]) l.push('Filament printing now: ' + b[now].type + ' ' + b[now].couleur + ' (AMS slot ' + b[now].fente + ')');
    l.push('Nozzle: ' + Math.round(+e.nozzle_temper || 0) + '°C (target ' + Math.round(+e.nozzle_target_temper || 0) + '), diameter ' + (e.nozzle_diameter || '0.4') + ' mm');
    l.push('Bed: ' + Math.round(+e.bed_temper || 0) + '°C (target ' + Math.round(+e.bed_target_temper || 0) + ')');
    if (e.chamber_temper !== undefined) l.push('Chamber: ' + Math.round(+e.chamber_temper) + '°C');
    l.push('Speed mode: ' + (VIT[e.spd_lvl] || '?'));
    if (pc(e.cooling_fan_speed) !== undefined) l.push('Part cooling fan: ' + pc(e.cooling_fan_speed) + '%');
    if (hu.humidity_raw !== undefined && hu.humidity_raw !== '') l.push('AMS humidity: ' + hu.humidity_raw + '%');
    else if (hu.humidity !== undefined) l.push('AMS humidity index (Bambu scale): ' + hu.humidity + '/5');
    return l.join('\n');
  }
  // Demande l'explication en arrière-plan (la pause n'attend pas après)
  function pourquoi(entree, img) {
    if (!entree || !img || entree.explication) return Promise.resolve(entree && entree.explication);
    entree.explique = true;
    return expliquer(img, contexte()).then(x => {
      entree.explication = { cause: x.cause, conseils: x.conseils };
      if (pauseIA && pauseIA.heure === entree.heure) {
        pauseIA.explication = entree.explication;
        pushover('💡 Cause probable : ' + x.cause + (x.conseils.length ? '\nÀ changer : ' + x.conseils.join(' · ') : ''));
      }
      return entree.explication;
    }, e => { console.error('[imprimante] explication : ' + e.message); throw e; })
      .then(x => { delete entree.explique; sauverSurv(); return x; }, e => { delete entree.explique; sauverSurv(); throw e; });
  }
  const dodo = ms => new Promise(r => setTimeout(r, ms));
  const lumiereAllumee = () => { const l = (etat.lights_report || []).filter(x => x.node === 'chamber_light')[0]; return !l || l.mode === 'on'; };
  const lumiere = on => commande({ system: { sequence_id: String(seq++), command: 'ledctrl', led_node: 'chamber_light',
    led_mode: on ? 'on' : 'off', led_on_time: 500, led_off_time: 500, loop_times: 0, interval_time: 0 } }, 'ledctrl');

  async function photo() {   // une image fraîche de la caméra (15 s au plus)
    const t = Date.now();
    for (let i = 0; i < 50; i++) {
      demandeA = Date.now(); camera();
      if (image && imageA > t + 500) return image;
      await dodo(300);
    }
    throw new Error(camErreur || 'La caméra ne donne pas d\'image');
  }
  async function photoEclairee() {   // dans le noir, l'IA ne voit rien : on allume la lumière le temps de la photo
    const eteinte = !lumiereAllumee();
    if (eteinte) { try { await lumiere(true); await dodo(2500); } catch (e) {} }
    try { return await photo(); } finally { if (eteinte) { try { await lumiere(false); } catch (e) {} } }
  }

  async function verifier(manuel) {
    if (verifEnCours) throw new Error('Vérification déjà en cours');
    verifEnCours = true; verifA = Date.now();
    try {
      let img = await photoEclairee();
      let r = await analyser(img, !!manuel);
      if (r.etat === 'echec' && r.confiance >= SEUIL && !manuel) {   // 2e avis, sur une nouvelle image
        await dodo(CONFIRMER_APRES);
        if (etat.gcode_state !== 'RUNNING') { derniere = Object.assign({ heure: Date.now() }, r, { etat: 'incertain', raison: 'Impression plus en cours' }); return derniere; }
        img = await photoEclairee();
        const r2 = await analyser(img, true);
        r = r2.etat === 'echec' && r2.confiance >= SEUIL ? r2 : Object.assign({}, r2, { doute: r.raison });
      }
      survErreur = '';
      derniere = Object.assign({ heure: Date.now() }, r);
      const pauser = r.etat === 'echec' && r.confiance >= SEUIL && !manuel && etat.gcode_state === 'RUNNING';
      const entree = noter(derniere, img, manuel, pauser);
      if (pauser) {
        let suite = 'Je l\'ai mise en pause.';
        try { await action('pause'); } catch (e) { survErreur = 'Pause refusée : ' + e.message; suite = 'Je n\'ai pas réussi à la mettre en pause.'; }
        annonce.annoncer('Attention, ton impression 3D a l\'air ratée. ' + (r.raison ? r.raison.trim().replace(/\.$/, '') + '. ' : '') + suite);
        pauseIA = { heure: derniere.heure, raison: r.raison, confiance: r.confiance, image: img, fichier: etat.subtask_name || '' };
        pushover('🍝 L\'IA a mis ton impression en pause : ' + r.raison + ' (' + (etat.subtask_name || 'impression') + '). Va voir la caméra.');
      }
      if (r.etat === 'echec') pourquoi(entree, img).catch(() => {});
      return derniere;
    } catch (e) {
      survErreur = e.code === 429 ? 'Limite gratuite de Gemini atteinte, nouvel essai plus tard'
        : e.code === 'CLE' ? e.message
        : /API key|401|403/.test(String(e.code) + e.message) ? 'Clé Gemini refusée (section IA)' : e.message;
      throw new Error(survErreur);
    } finally { verifEnCours = false; }
  }

  setInterval(() => {
    const e = etat;
    if (e.subtask_name !== tacheVue) { tacheVue = e.subtask_name; derniere = null; if (e.gcode_state === 'RUNNING' || e.gcode_state === 'PREPARE') pauseIA = null; }   // nouvelle impression
    if (pauseIA && e.gcode_state === 'RUNNING' && !repriseA) repriseA = Date.now();   // reprise après une pause de l'IA
    if (e.gcode_state !== 'RUNNING') repriseA = 0;
    if (!surv.actif || verifEnCours || !connecte || e.gcode_state !== 'RUNNING') return;
    if ((+e.layer_num || 0) < 3) return;                                 // les premières couches : rien à juger encore
    if (e.stg_cur !== undefined && +e.stg_cur !== 0 && +e.stg_cur !== 255 && +e.stg_cur !== -1) return;   // calibration, changement de filament…
    if (repriseA && Date.now() - repriseA < 10 * 60000) return;         // tu viens de reprendre : on te laisse 10 min tranquille
    if (Date.now() - verifA < INTERVALLE) return;
    verifier(false).catch(() => {});
  }, 15000);

  const pc = v => v === undefined || v === '' ? undefined : Math.round(100 * (+v) / 15);   // l'imprimante donne 0 à 15
  const h4 = n => ('0000' + (n >>> 0).toString(16).toUpperCase()).slice(-4);
  const code32 = n => h4(n >>> 16) + '_' + h4(n & 0xFFFF);   // ex. 0700_8011, comme sur l'écran et le wiki Bambu
  function couleur(c) { return c && /^[0-9A-Fa-f]{6}/.test(c) ? '#' + c.slice(0, 6) : ''; }

  return {
    name: 'Imprimante',
    icon: '🖨️',
    actions: {
      configurer: { label: 'Configurer l\'imprimante', run: async ({ ip, serie, code }) => {
        ip = String(ip || '').trim(); serie = String(serie || '').trim().toUpperCase(); code = String(code || '').trim();
        if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('Adresse IP invalide (ex. 192.168.2.50)');
        if (!serie) throw new Error('Entre le numéro de série');
        if (!code) throw new Error('Entre le code d\'accès');
        cfg = { ip, serie, code }; etat = {}; erreur = ''; image = null;
        if (camSock) camSock.destroy();
        fs.writeFileSync(FILE, JSON.stringify(cfg));
        connecter();
        return 'Enregistré';
      } },
      camera: { label: 'Caméra', run: async () => {
        demandeA = Date.now(); camera();
        if (!image || Date.now() - imageA > 30000) return { erreur: camErreur || 'Ouverture de la caméra…' };
        return { image: 'data:image/jpeg;base64,' + image.toString('base64') };
      } },
      pause: { label: 'Pause', run: () => action('pause') },
      reprendre: { label: 'Reprendre', run: () => action('resume') },
      arreter: { label: 'Arrêter', run: () => action('stop') },
      vitesse: { label: 'Vitesse', run: ({ niveau }) => {
        const n = Math.max(1, Math.min(4, Number.parseInt(niveau, 10) || 2));
        return commande({ print: { sequence_id: String(seq++), command: 'print_speed', param: String(n) } }, 'print_speed');
      } },
      lumiere: { label: 'Lumière', run: ({ on }) => lumiere(!!on) },
      surveillance: { label: 'Surveillance IA', run: async ({ actif }) => { surv.actif = !!actif; sauverSurv(); return 'OK'; } },
      verifier: { label: 'Vérifier maintenant', run: async () => {
        if (!connecte) throw new Error('Imprimante pas connectée');
        const r = await verifier(true);
        return { etat: r.etat, raison: r.raison, confiance: r.confiance };
      } },
      pauseIA: { label: 'Image de la pause IA', run: async () => pauseIA ? { image: 'data:image/jpeg;base64,' + pauseIA.image.toString('base64'), raison: pauseIA.raison, heure: pauseIA.heure } : null },
      journal: { label: 'Historique de l\'IA', run: async () => surv.journal.map(x => Object.assign({ photo: !!images[x.heure] }, x)) },
      photo: { label: 'Photo d\'une vérification', run: async ({ heure }) => {
        const img = images[+heure]; if (!img) throw new Error('Photo plus disponible (gardée jusqu\'au redémarrage du panneau)');
        return { image: 'data:image/jpeg;base64,' + img.toString('base64') };
      } },
      prix: { label: 'Prix du filament et de l\'électricité', run: async ({ kg, kwh }) => {
        const p = prix();
        if (kg !== undefined) { if (!(+kg > 0 && +kg < 500)) throw new Error('Prix du filament invalide'); p.kg = +kg; }
        if (kwh !== undefined) { if (!(+kwh > 0 && +kwh < 5)) throw new Error('Prix de l\'électricité invalide'); p.kwh = +kwh; }
        fs.writeFileSync(PRIX_FILE, JSON.stringify(p));
        return p;
      } },
      expliquer: { label: 'Pourquoi ça a raté ?', run: async ({ heure }) => {
        const x = surv.journal.filter(j => j.heure === +heure)[0];
        if (!x) throw new Error('Vérification introuvable');
        if (x.explication) return x.explication;
        if (!images[x.heure]) throw new Error('Photo plus disponible (gardée jusqu\'au redémarrage du panneau)');
        return pourquoi(x, images[x.heure]);
      } },
      bobine: { label: 'Enregistrer une bobine', run: async x => inv.enregistrer(x || {}) },
      bobineSupprimer: { label: 'Enlever une bobine', run: async ({ id }) => inv.supprimer(id) },
      bobineSeuil: { label: 'Alerte pour racheter', run: async ({ g }) => inv.seuil(g) },
      oublierPause: { label: 'Fermer l\'alerte IA', run: async () => { pauseIA = null; return 'OK'; } },
    },
    async status() {
      if (!cfg.ip) return { configure: false };
      const e = etat, lum = (e.lights_report || []).filter(l => l.node === 'chamber_light')[0];
      const ams = [], ec = gEnCours();
      ((e.ams && e.ams.ams) || []).forEach((u, n) => (u.tray || []).forEach(t => {
        const fente = 'ABCD'.charAt(n) + (+t.id + 1), x = t.tray_type ? resteInventaire(fente, ec) : null, rfid = puce(t);
        const reste = rfid && +t.remain >= 0 ? +t.remain : x ? x.pct : undefined;
        ams.push({ fente, type: t.tray_type || '', couleur: couleur(t.tray_color), reste, grammes: x ? x.g : undefined,
          estime: !(rfid && +t.remain >= 0) && !!x, inconnue: !!t.tray_type && !x && !(rfid && +t.remain >= 0), actif: e.ams.tray_now === String(n * 4 + +t.id) });
      }));
      // La bobine externe (Ext) : l'imprimante garde un type par défaut même vide, alors on la montre seulement quand elle sert
      if (e.vt_tray && e.vt_tray.tray_type && e.ams && e.ams.tray_now === '254') ams.push({ fente: 'Ext', type: e.vt_tray.tray_type, couleur: couleur(e.vt_tray.tray_color), actif: e.ams && e.ams.tray_now === '254' });
      return {
        configure: true, annonce: annonce.enAttente(), ip: cfg.ip, connecte: connecte && Date.now() - vuA < 120000, erreur: connecte ? '' : erreur,
        etat: e.gcode_state || '', fichier: e.subtask_name || '', pourcent: e.mc_percent, restant: e.mc_remaining_time,
        couche: e.layer_num, couches: e.total_layer_num,
        buse: e.nozzle_temper, buseCible: e.nozzle_target_temper, plateau: e.bed_temper, plateauCible: e.bed_target_temper,
        humidite: ((e.ams && e.ams.ams) || []).map(u => ({ pct: u.humidity_raw !== undefined && u.humidity_raw !== '' ? +u.humidity_raw : undefined,
          niveau: u.humidity !== undefined ? +u.humidity : undefined, temp: u.temp !== undefined && +u.temp > 0 ? +u.temp : undefined })),
        vitesse: e.spd_lvl, etape: e.stg_cur, wifi: e.wifi_signal, buseDiametre: e.nozzle_diameter,
        ventilos: { piece: pc(e.cooling_fan_speed), aux: pc(e.big_fan1_speed), caisson: pc(e.big_fan2_speed) },
        hms: (e.hms || []).map(h => code32(h.attr) + '_' + code32(h.code)),
        erreurTexte: e.print_error ? code32(e.print_error) : '',
        caisson: e.chamber_temper, lumiere: lum ? lum.mode === 'on' : undefined, ams, erreurCode: e.print_error || 0,
        filament: filamentStatut(), assez: assezFilament(), inventaire: inv.statut(fentes(), ec),
        historique: fil.historique.slice(0, 30).map(function (h) { return avecCout(h, this); }, prix()), statsFilament: stats(),
        ia: { actif: !!surv.actif, cle: cleIA(),
          enCours: verifEnCours, erreur: survErreur, derniere: derniere && { heure: derniere.heure, etat: derniere.etat, raison: derniere.raison, confiance: derniere.confiance },
          pause: pauseIA && { heure: pauseIA.heure, raison: pauseIA.raison, fichier: pauseIA.fichier, explication: pauseIA.explication } },
      };
    },
  };
};
