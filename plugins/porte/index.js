// Maison > Porte : une caméra USB branchée dans la tour vise la porte.
// - quand ça bouge, elle allume la lumière choisie, pendant les heures choisies (lumiere.js) ;
// - elle dit si la porte est ouverte ou fermée, après qu'on lui a montré les deux une fois (vision.js).
// Les images restent dans la mémoire de la tour : jamais enregistrées, jamais envoyées ailleurs. Le micro n'est pas utilisé.
// Réglages et exemples de la porte gardés dans porte.json.
const fs = require('node:fs');
const path = require('node:path');
const stats = require('../serveur/stats');
const camera = require('./camera');
const creerLumiere = require('./lumiere');
const vision = require('./vision');

const FICHIER = path.join(__dirname, '..', '..', 'porte.json');
const SEUILS = { faible: 14, normale: 9, forte: 5.5 };
const CALME = 1200;              // la porte est regardée seulement quand plus rien ne bouge devant
const NOUVEAU_PASSAGE = 60000;
const EXEMPLES_MAX = 8;          // par état : de jour, de soir, lumière allumée ou éteinte
const DOUTE = 3 * 60000;         // elle ne reconnaît plus la porte depuis ce temps-là : on le dit
const JOURNAL_MAX = 40;
const ETATS = ['fermee', 'ouverte'];

const borne = (v, min, max) => Math.max(min, Math.min(max, v));

module.exports = cfg => {
  if (!stats.ACTIF) return null;   // sur la tablette : pas de caméra USB

  const reg = {
    actif: false, lumiere: '', de: 17 * 60, a: 23 * 60, minutes: 5, sensibilite: 'normale', partout: true,
    zone: { x: 0.3, y: 0.1, l: 0.4, h: 0.85 }, exemples: [], porte: '', depuis: 0, journal: [],
  };
  try { Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) { /* premier démarrage */ }
  function sauver() {
    try { fs.writeFileSync(FICHIER + '.tmp', JSON.stringify(reg)); fs.renameSync(FICHIER + '.tmp', FICHIER); } catch (e) { console.error('[porte] ' + e.message); }
  }
  let exemples = [];
  const relireExemples = () => { exemples = reg.exemples.map(e => ({ etat: e.etat, v: Buffer.from(e.v, 'base64') })); };
  relireExemples();

  const lumiere = creerLumiere(reg);
  let images = [], grilles = [], suite = 0, bouge = 0, passage = 0, tour = 0;
  let candidat = '', fois = 0, reconnue = Date.now(), noir = false;

  function noter(quoi) {
    reg.journal.push({ t: Date.now(), quoi });
    reg.journal = reg.journal.slice(-JOURNAL_MAX);
    sauver();
  }

  async function passe() {
    const nouveau = Date.now() - passage > NOUVEAU_PASSAGE;
    passage = Date.now();
    const allumee = await lumiere.mouvement();
    if (allumee) noter('allumee'); else if (nouveau) noter('passage');
  }

  function regarderMouvement() {
    if (grilles.length < 3) return;
    const m = vision.mouvement(grilles[0], grilles[2], SEUILS[reg.sensibilite] || SEUILS.normale, reg.partout ? null : reg.zone);
    if (m.lumiere || lumiere.sourd()) { suite = 0; bouge = Date.now(); return; }
    suite = m.bouge ? suite + 1 : 0;
    if (suite < 2) return;       // une seule image différente : du grain, pas quelqu'un
    bouge = Date.now();
    passe().catch(e => console.error('[porte] ' + e.message));
  }

  const deuxEtats = () => ETATS.every(x => exemples.some(e => e.etat === x));
  function regarderPorte() {
    if (!deuxEtats() || Date.now() - bouge < CALME) { fois = 0; return; }
    const s = vision.signature(images, reg.zone);
    noir = s.noir;
    const vu = noir ? '' : vision.reconnaitre(s.v, exemples);
    if (!vu) { fois = 0; return; }
    fois = vu === candidat ? fois + 1 : 1;
    candidat = vu;
    if (fois < 2) return;
    reconnue = Date.now();
    if (vu === reg.porte) return;
    reg.porte = vu; reg.depuis = Date.now();
    noter(vu);
  }

  const cam = camera(img => {
    images = images.concat([img]).slice(-3);
    grilles = grilles.concat([vision.blocs(img)]).slice(-3);
    regarderMouvement();
    if (++tour % 5 === 0) regarderPorte();   // une fois par seconde
  }, cfg.entree);

  function changerZone(z) {
    const n = ['x', 'y', 'l', 'h'].map(k => Number(z && z[k]));
    if (!n.every(Number.isFinite)) throw new Error('Cadre invalide');
    const x = borne(n[0], 0, 0.95), y = borne(n[1], 0, 0.95), l = Math.min(n[2], 1 - x), h = Math.min(n[3], 1 - y);
    if (l < 0.05 || h < 0.05) throw new Error('Le cadre est trop petit');
    reg.zone = { x, y, l, h };
    // Les exemples montraient l'ancien cadre
    reg.exemples = []; reg.porte = ''; reg.depuis = 0; relireExemples();
  }

  const minutesJour = v => Number.isInteger(v) && v >= 0 && v < 1440;

  return {
    name: 'Porte',
    icon: '🚪',
    async status() {
      const marche = cam.etat.etat === 'marche';
      return {
        camera: cam.etat, porte: reg.porte, depuis: reg.depuis, noir,
        doute: marche && !!reg.porte && Date.now() - Math.max(reconnue, bouge) > DOUTE,
        bouge: marche && Date.now() - bouge < 2500,
        exemples: ETATS.reduce((o, x) => { o[x] = exemples.filter(e => e.etat === x).length; return o; }, {}),
        zone: reg.zone, actif: reg.actif, de: reg.de, a: reg.a, minutes: reg.minutes, sensibilite: reg.sensibilite, partout: reg.partout,
        lumiere: lumiere.etat(), lumieres: lumiere.liste().map(l => ({ cle: l.cle, nom: l.nom })),
        journal: reg.journal.slice(-20),
      };
    },
    actions: {
      zone: { label: 'Cadrer la porte', run: async z => { changerZone(z); sauver(); return 'Cadre gardé'; } },
      montrer: { label: 'Montrer la porte', run: async ({ etat }) => {
        if (!ETATS.includes(etat)) throw new Error('Choisis ouverte ou fermée');
        if (cam.etat.etat !== 'marche' || images.length < 3) throw new Error('La caméra ne donne pas encore d\'image');
        if (Date.now() - bouge < CALME) throw new Error('Ça bouge encore devant la caméra. Recule un peu, puis réessaie.');
        const s = vision.signature(images, reg.zone);
        if (s.noir) throw new Error('Il fait trop noir pour voir la porte. Allume la lumière, puis réessaie.');
        const memes = reg.exemples.filter(e => e.etat === etat).slice(1 - EXEMPLES_MAX), autres = reg.exemples.filter(e => e.etat !== etat);
        reg.exemples = autres.concat(memes, [{ etat, v: Buffer.from(Uint8Array.from(s.v)).toString('base64') }]);
        relireExemples();
        candidat = etat; fois = 0; reconnue = Date.now();
        if (reg.porte !== etat) { reg.porte = etat; reg.depuis = Date.now(); }
        sauver();
        return 'OK, je m\'en souviens';
      } },
      recommencer: { label: 'Oublier la porte', run: async () => { changerZone(reg.zone); sauver(); return 'Montre-moi la porte fermée, puis ouverte'; } },
      reglages: { label: 'Réglages', run: async r => {
        if (typeof r.lumiere === 'string' && lumiere.liste().some(l => l.cle === r.lumiere)) { reg.lumiere = r.lumiere; lumiere.oublier(); }
        if (typeof r.actif === 'boolean') reg.actif = r.actif;
        if (typeof r.partout === 'boolean') reg.partout = r.partout;
        if (minutesJour(r.de)) reg.de = r.de;
        if (minutesJour(r.a)) reg.a = r.a;
        if ([0, 2, 5, 10].includes(r.minutes)) reg.minutes = r.minutes;
        if (Object.keys(SEUILS).includes(r.sensibilite)) reg.sensibilite = r.sensibilite;
        sauver();
        return 'OK';
      } },
    },
    async fichier(req, res, url) {
      const img = url.pathname === '/f/porte/image' ? cam.image() : null;
      if (!img) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
      return res.end(img);
    },
  };
};
