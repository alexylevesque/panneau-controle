// Commissions > Colis : suivi des colis. Postes Canada est suivi en direct (aux 20 min) ;
// pour les autres transporteurs, le panneau garde le numéro et affiche un code QR vers la page de suivi.
// La liste vit dans colis.json sur la tablette.
const fs = require('fs');
const path = require('path');
const https = require('https');
const qs = require('querystring');

const FILE = path.join(__dirname, '..', '..', 'colis.json');
const PO_FILE = path.join(__dirname, '..', '..', 'pushover.json');

const TRANSPORTEURS = {
  postes: { nom: 'Postes Canada', direct: true, lien: n => 'https://www.canadapost-postescanada.ca/track-reperage/fr#/search?searchFor=' + n },
  purolator: { nom: 'Purolator', lien: n => 'https://www.purolator.com/fr/expedition/suivi?pin=' + n },
  ups: { nom: 'UPS', lien: n => 'https://www.ups.com/track?loc=fr_CA&tracknum=' + n },
  fedex: { nom: 'FedEx', lien: n => 'https://www.fedex.com/fedextrack/?trknbr=' + n },
  amazon: { nom: 'Amazon', lien: n => 'https://track.amazon.ca/tracking/' + n },
  intelcom: { nom: 'Intelcom', lien: n => 'https://intelcomexpress.com/fr/suivi/?trackingNumber=' + n },
  dhl: { nom: 'DHL', lien: n => 'https://www.dhl.com/ca-fr/home/suivi.html?tracking-id=' + n },
  autre: { nom: 'Autre', lien: n => 'https://parcelsapp.com/fr/tracking/' + n },
};

// Devine le transporteur d'après la forme du numéro
function deviner(n) {
  if (/^1Z[0-9A-Z]{16}$/.test(n)) return 'ups';
  if (/^TBA\d+$/.test(n) || /^TBC\d+$/.test(n)) return 'amazon';
  if (/^INTL/.test(n)) return 'intelcom';
  if (/^[A-Z]{2}\d{9}CA$/.test(n) || /^\d{16}$/.test(n) || /^\d{11}$/.test(n)) return 'postes';
  if (/^\d{12}$/.test(n)) return 'purolator';
  if (/^\d{15}$/.test(n) || /^\d{20,22}$/.test(n)) return 'fedex';
  if (/^\d{10}$/.test(n)) return 'dhl';
  return 'autre';
}

function getJSON(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 15000, headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 6.0.1; SM-T580) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/96.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*', 'Accept-Language': 'fr-CA,fr;q=0.9',
      'Referer': 'https://www.canadapost-postescanada.ca/track-reperage/fr' } }, res => {
      let d = ''; res.setEncoding('utf8'); res.on('data', c => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('Postes Canada : réponse illisible (' + res.statusCode + ')')); } });
    });
    req.on('timeout', () => req.destroy(new Error('Postes Canada ne répond pas')));
    req.on('error', reject);
  });
}

// Étape du colis, pour la barre de progression : 0 Reçu · 1 En route · 2 En livraison · 3 Livré (ou prêt au comptoir)
function etape(statut, evs) {
  const st = String(statut || ''), d = String((evs[0] && evs[0].texte) || '').toLowerCase();
  if (/^Delivered$/i.test(st) || /\blivr[ée]/.test(d) && !/en cours de livraison|tentative/.test(d)) return { n: 3, mot: 'Livré' };
  if (/ReadyPickup/i.test(st) || /pr[eê]t .*ramass|disponible .*ramass|comptoir/.test(d)) return { n: 3, mot: 'Prêt à ramasser', comptoir: true };
  if (/en cours de livraison|out for delivery|sorti pour livraison/.test(d)) return { n: 2, mot: 'En livraison aujourd\'hui' };
  if (/tentative|avis|notice/.test(d)) return { n: 2, mot: 'Tentative de livraison' };
  if (!evs.length) return { n: 0, mot: 'En attente' };
  if (evs.length <= 1 && /reçu|re[cç]u|électronique|electronic|information/.test(d)) return { n: 0, mot: 'Reçu par l\'expéditeur' };
  return { n: 1, mot: 'En route' };
}

module.exports = () => {
  let liste = [];
  try { liste = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) {}
  if (!Array.isArray(liste)) liste = [];
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(liste)); } catch (e) {} };

  function notifier(c, texte) {
    if (c.prevenir === false) return;
    let po = {}; try { po = JSON.parse(fs.readFileSync(PO_FILE, 'utf8')); } catch (e) {}
    if (!po.user || !po.token) return;
    const body = qs.stringify({ token: po.token, user: po.user, device: 'iphone', title: '📦 ' + (c.nom || 'Ton colis'), message: texte, sound: 'pushover' });
    const req = https.request({ host: 'api.pushover.net', path: '/1/messages.json', method: 'POST', timeout: 10000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, res => res.resume());
    req.on('error', () => {}); req.on('timeout', () => req.destroy());
    req.end(body);
  }

  async function suivrePostes(c) {
    let j;
    if (process.env.COLIS_FICHIER) { try { j = JSON.parse(fs.readFileSync(process.env.COLIS_FICHIER, 'utf8'))[c.num]; } catch (e) {} }
    else j = await getJSON('https://www.canadapost-postescanada.ca/track-reperage/rs/track/json/package/' + encodeURIComponent(c.num) + '/detail');
    if (!j || j.error) {
      c.erreur = j && j.error ? (j.error.descFr || j.error.descEn || 'Introuvable') : 'Pas de réponse';
      if (/aucun historique|no pin history/i.test(c.erreur)) c.erreur = 'Pas encore dans le système de Postes Canada';
      return;
    }
    c.erreur = '';
    const evs = (j.events || []).map(e => ({
      date: e.datetime ? e.datetime.date : '', heure: e.datetime ? String(e.datetime.time || '').slice(0, 5) : '',
      texte: e.descFr || e.descEn || '', lieu: e.locationAddr ? [e.locationAddr.city, e.locationAddr.regionCd].filter(x => x).join(', ') : '',
    })).sort((a, b) => (b.date + b.heure).localeCompare(a.date + a.heure));
    const avant = c.etape ? c.etape.n : -1, motAvant = c.etape ? c.etape.mot : '';
    c.events = evs.slice(0, 40);
    c.etape = etape(j.status, evs);
    const x = j.expectedDlvryDateTime || {};
    c.prevu = x.revisedDate || x.dlvryDate || '';
    c.livreLe = c.etape.n === 3 ? (j.actualDlvryDate || (evs[0] && evs[0].date) || '') : '';
    c.service = j.productNmFr || j.productNmEn || c.service || '';
    // Les changements qui valent une notif
    if (avant > -1 && c.etape.mot !== motAvant) {
      if (c.etape.n === 3) notifier(c, c.etape.comptoir ? 'Prêt à ramasser' + (evs[0] && evs[0].lieu ? ' à ' + evs[0].lieu : '') : 'Livré!');
      else if (c.etape.n === 2 && avant < 2) notifier(c, c.etape.mot);
    }
  }

  async function rafraichir(c) {
    if (!TRANSPORTEURS[c.transporteur] || !TRANSPORTEURS[c.transporteur].direct) return;
    try { await suivrePostes(c); } catch (e) { c.erreur = e.message; }
    c.maj = Date.now();
  }
  let occupe = false;
  async function toutRafraichir(force) {
    if (occupe) return; occupe = true;
    // Les colis livrés depuis plus de 3 jours s'en vont tout seuls
    const limite = Date.now() - 3 * 86400000;
    liste = liste.filter(c => !(c.etape && c.etape.n === 3 && c.vuLivre && c.vuLivre < limite));
    for (const c of liste) {
      if (c.etape && c.etape.n === 3) { if (!c.vuLivre) c.vuLivre = Date.now(); if (!force) continue; }
      if (!force && c.maj && Date.now() - c.maj < 15 * 60 * 1000) continue;
      await rafraichir(c);
    }
    save(); occupe = false;
  }
  setTimeout(() => toutRafraichir(), 5000);
  setInterval(() => toutRafraichir(), 20 * 60 * 1000);

  function vue(c) {
    const t = TRANSPORTEURS[c.transporteur] || TRANSPORTEURS.autre;
    return Object.assign({}, c, { transporteurNom: t.nom, direct: !!t.direct, lien: t.lien(c.num) });
  }

  return {
    name: 'Colis',
    icon: '📦',
    async status() {
      return { colis: liste.map(vue), transporteurs: Object.keys(TRANSPORTEURS).map(k => ({ id: k, nom: TRANSPORTEURS[k].nom })) };
    },
    actions: {
      deviner: { label: 'Deviner le transporteur', run: async (p) => deviner(String(p.num || '').replace(/[\s-]/g, '').toUpperCase()) },
      ajouter: { label: 'Ajouter un colis', run: async (p) => {
        const num = String(p.num || '').replace(/[\s-]/g, '').toUpperCase();
        if (!/^[A-Z0-9]{6,40}$/.test(num)) throw new Error('Numéro de suivi invalide');
        if (liste.some(c => c.num === num)) throw new Error('Ce colis est déjà dans la liste');
        const c = { id: Date.now().toString(36), num, nom: String(p.nom || '').trim().slice(0, 40) || 'Colis',
          transporteur: TRANSPORTEURS[p.transporteur] ? p.transporteur : deviner(num), ajoute: Date.now(), events: [], prevenir: true };
        liste.unshift(c);
        await rafraichir(c); save();
        return vue(c);
      } },
      modifier: { label: 'Modifier', run: async (p) => {
        const c = liste.find(x => x.id === p.id); if (!c) throw new Error('Colis introuvable');
        if (typeof p.nom === 'string' && p.nom.trim()) c.nom = p.nom.trim().slice(0, 40);
        if (typeof p.prevenir === 'boolean') c.prevenir = p.prevenir;
        if (TRANSPORTEURS[p.transporteur] && p.transporteur !== c.transporteur) { c.transporteur = p.transporteur; c.etape = null; c.events = []; await rafraichir(c); }
        save(); return vue(c);
      } },
      enlever: { label: 'Enlever', run: async (p) => { liste = liste.filter(c => c.id !== p.id); save(); return true; } },
      rafraichir: { label: 'Rafraîchir', run: async () => { await toutRafraichir(true); return liste.map(vue); } },
    },
  };
};
