// Accueil en widgets : garde chaque widget, sa taille et sa case (col 0-3, lig 0-2) dans accueil.json.
const fs = require('fs');
const path = require('path');
const FICHIER = path.join(__dirname, '..', '..', 'accueil.json');
const TYPES = ['heure', 'meteo', 'imprimante', 'iphone', 'musique', 'tele', 'macmini', 'wifi', 'notifs'];
const TAILLES = ['petit', 'large', 'grand'];

let widgets = null;
try { widgets = JSON.parse(fs.readFileSync(FICHIER, 'utf8')).widgets; } catch (e) {}

module.exports = () => ({
  name: 'Accueil',
  icon: '🏠',
  actions: {
    sauver: {
      label: 'Garder la disposition',
      run: async ({ widgets: liste }) => {
        if (!Array.isArray(liste)) throw new Error('Liste invalide');
        const vus = {};
        widgets = liste.filter(w => w && TYPES.indexOf(w.type) > -1 && !vus[w.type] && (vus[w.type] = 1))
          .map(w => ({ type: w.type, taille: TAILLES.indexOf(w.taille) > -1 ? w.taille : 'petit',
            col: Math.max(0, Math.min(3, Number.parseInt(w.col, 10) || 0)), lig: Math.max(0, Math.min(2, Number.parseInt(w.lig, 10) || 0)) }));
        fs.writeFileSync(FICHIER, JSON.stringify({ widgets }));
        return 'OK';
      },
    },
  },
  async status() { return { widgets }; },   // null = disposition de départ (choisie par la page)
});
