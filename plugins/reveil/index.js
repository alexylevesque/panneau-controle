// Réveil Pablo : quand l'alarme de l'iPhone est arrêtée, l'appli Raccourcis appelle « reveil » (voir GUIDE-REVEIL.md).
// Pablo dit l'heure, la météo et les rendez-vous dans le Google Home, puis met une chanson.
// Les rendez-vous arrivent de l'iPhone avec l'appel : ils sont dits, jamais gardés, et ne sortent pas de la maison.
// Réglages gardés dans reveil.json : { source, derniere }.
const fs = require('fs');
const path = require('path');
const textes = require('./textes');
const chansons = require('./chansons');

const FICHIER = path.join(__dirname, '..', '..', 'reveil.json');
const PATIENCE = 60000;            // une phrase attend que celle d'avant soit finie
const SOURCES = ['top', 'fichiers', 'aucune'];

module.exports = () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return null;   // comme la voix : seulement sur le serveur (Z200)

  let reg = { source: 'top', derniere: '' };
  try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) { /* premier démarrage */ }
  const sauver = () => fs.writeFileSync(FICHIER, JSON.stringify(reg));
  const plugin = id => (global.panneauPlugins || {})[id];
  let enCours = null, dernier = null;

  async function texteMeteo() {
    const p = plugin('meteo');
    return textes.meteo(p ? (await p.status()).meteo : null);
  }

  async function derouler(moi, rdv) {
    const sortie = plugin('sortie');
    const encore = () => enCours === moi;
    // Tout se prépare pendant que Pablo dit bonjour
    const chanson = reg.source === 'aucune' ? Promise.resolve(null) : chansons.choisir(reg.source, reg.derniere);
    chanson.catch(() => {});       // l'erreur est lue plus bas
    const phrases = [textes.bonjour(new Date()), texteMeteo()];
    if (rdv) phrases.push(textes.rendezVous(rdv));
    for (let i = 0; i < phrases.length; i++) {
      try { await sortie.annoncer(await phrases[i], PATIENCE, encore); }
      catch (e) {
        if (!encore()) return;
        // Google Home débranché ou occupé : la tablette dit ce qui reste, sans chanson
        const voix = plugin('voix');
        if (voix) voix.annoncer((await Promise.all(phrases.slice(i))).join(' '));
        throw e;
      }
    }
    const c = await chanson;
    if (!c || !encore()) return;
    await sortie.annoncer('Et voici ' + c.titre + '.', PATIENCE, encore);
    await sortie.jouer(c.son, c.type, c.titre, encore);
    moi.chanson = c.titre;
    reg.derniere = c.cle;
    sauver();
  }

  function lancer(rdv, essai) {
    const moi = enCours = { quand: Date.now(), essai, rdv: rdv ? rdv.length : null, chanson: '', probleme: '' };
    dernier = moi;
    derouler(moi, rdv)
      .catch(e => { if (enCours === moi) { moi.probleme = e.message; console.error('[reveil] ' + e.message); } })
      .finally(() => { if (enCours === moi) enCours = null; });
  }

  return {
    name: 'Réveil',
    icon: '⏰',
    actions: {
      // Appelé par l'iPhone. rdv : le texte des rendez-vous du jour (facultatif). Répond tout de suite, Pablo parle ensuite.
      reveil: { label: 'Réveiller', run: async ({ rdv, essai }) => {
        if (enCours) return 'Pablo parle déjà';
        let l = null, probleme = '';
        if (typeof rdv === 'string') { try { l = textes.lireRdv(rdv); } catch (e) { probleme = e.message; } }
        lancer(l, essai === true);
        dernier.probleme = probleme;
        return probleme || 'Pablo te réveille';
      } },
      arreter: { label: 'Arrêter', run: async () => {
        enCours = null;
        await plugin('sortie').arreter();
        return 'OK';
      } },
      reglages: { label: 'Réglages', run: async ({ source }) => {
        if (!SOURCES.includes(source)) throw new Error('Choix inconnu');
        reg.source = source;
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
      return { source: reg.source, chansons: chansons.lister(), enCours: !!enCours, dernier, hautParleur: s ? s.nom() : '' };
    },
  };
};
