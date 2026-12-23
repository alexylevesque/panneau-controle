// Réveil Pablo : quand l'alarme de l'iPhone sonne (ou est arrêtée), l'appli Raccourcis appelle « reveil » (voir GUIDE-REVEIL.md).
// La lumière s'allume à fond et une chanson part dans le Google Home. Quand elle finit, Pablo dit l'heure, la météo et les rendez-vous.
// Les rendez-vous arrivent de l'iPhone avec l'appel : ils sont dits, jamais gardés, et ne sortent pas de la maison.
// Réglages gardés dans reveil.json : { source, derniere, lumiere, volume }.
const fs = require('fs');
const path = require('path');
const textes = require('./textes');
const chansons = require('./chansons');

const FICHIER = path.join(__dirname, '..', '..', 'reveil.json');
const PATIENCE = 60000;            // une phrase attend que celle d'avant soit finie
const APRES_ARRET = 1500;          // Pablo confirme d'abord que l'alarme est arrêtée, puis il dit bonjour
const VOLUME_MAX = 75;             // % : le réveil ne joue jamais plus fort que ça
const SOURCES = ['top', 'fichiers', 'aucune'];

module.exports = () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return null;   // comme la voix : seulement sur le serveur (Z200)

  let reg = { source: 'top', derniere: '', lumiere: true, volume: VOLUME_MAX };
  try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) { /* premier démarrage */ }
  if (!reg.jusqua75) Object.assign(reg, { volume: VOLUME_MAX, jusqua75: true });   // l'ancien maximum, 50 %, était gardé dans le fichier
  const sauver = () => fs.writeFileSync(FICHIER, JSON.stringify(reg));
  const plugin = id => (global.panneauPlugins || {})[id];
  let enCours = null, dernier = null;

  async function texteMeteo() {
    const p = plugin('meteo');
    return textes.meteo(p ? (await p.status()).meteo : null);
  }

  // Les lumières Kasa, à 100 % si elles ont un gradateur
  async function allumer() {
    const p = plugin('prises');
    const l = p ? (await p.status()).kasa || [] : [];
    await Promise.all(l.map(k => (k.gradateur ? p.actions.kasaLum.run({ id: k.id, lum: 100 }) : p.actions.kasaBasculer.run({ id: k.id, on: true }))));
  }

  // Résout quand la chanson est finie (ou tout de suite s'il n'y en a pas)
  async function chanter(moi, encore) {
    if (reg.source === 'aucune') return;
    const c = await chansons.choisir(reg.source, reg.derniere);
    const { fin } = await plugin('sortie').jouer(c.son, c.type, c.titre, () => encore() && !moi.sauter);
    moi.chanson = c.titre;
    reg.derniere = c.cle;
    sauver();
    await fin;
  }

  async function parler(rdv, encore) {
    const phrases = [Promise.resolve(textes.bonjour(new Date())), texteMeteo()];
    if (rdv) phrases.push(Promise.resolve(textes.rendezVous(rdv)));
    for (let i = 0; i < phrases.length; i++) {
      try { await plugin('sortie').annoncer(await phrases[i], PATIENCE, encore); }
      catch (e) {
        // Google Home débranché ou occupé : la tablette dit ce qui reste
        const voix = plugin('voix');
        if (encore() && voix) voix.annoncer((await Promise.all(phrases.slice(i))).join(' '));
        throw e;
      }
    }
  }

  // Le Google Home passe au volume du réveil, puis revient à celui d'avant (sauf si quelqu'un l'a changé entre les deux)
  let volumeAvant = null;
  async function volumeReveil() {
    const s = plugin('sortie'), v = await s.volume();
    if (volumeAvant === null) volumeAvant = v;
    if (v !== reg.volume) await s.volume(reg.volume);
  }
  async function remettreVolume() {
    const s = plugin('sortie');
    await s.silencieux();          // la dernière phrase est encore en train de jouer
    if (enCours || volumeAvant === null) return;
    const avant = volumeAvant;
    volumeAvant = null;
    if (await s.volume() === reg.volume && avant !== reg.volume) await s.volume(avant);
  }

  // Lumière et chanson en même temps, puis Pablo. Un problème n'empêche pas la suite.
  async function derouler(moi, rdv) {
    const encore = () => enCours === moi;
    const noter = e => {
      if (!encore()) return;       // arrêté exprès
      moi.probleme = [moi.probleme, e.message].filter(Boolean).join(' ; ');
      console.error('[reveil] ' + e.message);
    };
    if (reg.lumiere) allumer().catch(noter);
    await volumeReveil().catch(noter);
    await chanter(moi, encore).catch(e => { if (!moi.sauter) noter(e); });
    moi.parle = true;
    if (moi.sauter) await new Promise(r => setTimeout(r, APRES_ARRET));
    if (encore()) await parler(rdv, encore).catch(noter);
    if (encore()) enCours = null;
    await remettreVolume();
  }

  function lancer(rdv, essai, probleme) {
    const moi = enCours = { quand: Date.now(), essai, rdv: rdv ? rdv.length : null, chanson: '', probleme };
    dernier = moi;
    derouler(moi, rdv).catch(e => console.error('[reveil] ' + e.message));
  }

  return {
    name: 'Réveil',
    icon: '⏰',
    actions: {
      // Appelé par l'iPhone. rdv : le texte des rendez-vous du jour (facultatif). Répond tout de suite, Pablo parle ensuite.
      reveil: { label: 'Réveiller', run: async ({ rdv, essai }) => {
        if (enCours) return 'Le réveil est déjà parti';
        let l = null, probleme = '';
        if (typeof rdv === 'string') { try { l = textes.lireRdv(rdv); } catch (e) { probleme = e.message; } }
        lancer(l, essai === true, probleme);
        return probleme || 'Pablo te réveille';
      } },
      // bonjour : on arrête la chanson, mais Pablo dit quand même l'heure, la météo et les rendez-vous
      arreter: { label: 'Arrêter', run: async ({ bonjour } = {}) => {
        if (bonjour === true && enCours && !enCours.parle) enCours.sauter = true;
        else enCours = null;
        await plugin('sortie').arreter();
        return 'OK';
      } },
      reglages: { label: 'Réglages', run: async ({ source, lumiere, volume }) => {
        if (SOURCES.includes(source)) reg.source = source;
        if (typeof lumiere === 'boolean') reg.lumiere = lumiere;
        if (Number.isFinite(volume)) reg.volume = Math.max(10, Math.min(VOLUME_MAX, Math.round(volume)));
        sauver();
        return 'OK';
      } },
      supprimer: { label: 'Enlever une chanson', run: async ({ nom }) => { chansons.supprimer(nom); return 'OK'; } },
    },
    async fichier(req, res, url) {
      const repondre = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
      if (url.pathname !== '/f/reveil/chanson' || req.method !== 'POST') return repondre(404, { ok: false, error: 'Introuvable' });
      try { await chansons.recevoir(req, url.searchParams.get('nom')); repondre(200, { ok: true }); }
      catch (e) { req.resume(); repondre(400, { ok: false, error: e.message }); }
    },
    async status() {
      const s = plugin('sortie');
      return { source: reg.source, lumiere: reg.lumiere, volume: reg.volume, chansons: chansons.lister(), enCours: !!enCours, dernier, hautParleur: s ? s.nom() : '' };
    },
  };
};
