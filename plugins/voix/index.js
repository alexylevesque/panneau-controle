// Commande vocale « Hé iPad »
// L'appli Pont iPhone (sur la tablette) écoute le micro avec la reconnaissance vocale d'Android
// et envoie ici chaque phrase entendue (avec les autres façons possibles de l'écrire).
// La page du panneau vient les chercher, trouve « Hé iPad » et fait la commande.
// Réglage gardé dans voix.json : { actif }.
const fs = require('fs');
const path = require('path');

const FICHIER = path.join(__dirname, '..', '..', 'voix.json');

module.exports = () => {
  let reg = { actif: true };
  try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) {}
  function sauver() { try { fs.writeFileSync(FICHIER, JSON.stringify(reg)); } catch (e) {} }

  let n = 0;
  const phrases = [];           // les dernières phrases entendues : { n, textes, quand }
  const pont = { etat: '', vu: 0, version: '' };

  function ajouter(textes) {
    textes = (Array.isArray(textes) ? textes : [textes]).map(t => String(t || '').slice(0, 300)).filter(Boolean).slice(0, 5);
    if (!textes.length) return;
    phrases.push({ n: ++n, textes, quand: Date.now() });
    while (phrases.length > 10) phrases.shift();
  }

  return {
    name: 'Commande vocale',
    icon: '🎙️',
    actions: {
      // Envoyé par Pont iPhone : ce qu'il a entendu (ou rien, juste pour donner des nouvelles).
      // La réponse lui dit s'il doit écouter.
      entendu: { label: 'Phrase entendue', run: async (p) => {
        pont.vu = Date.now();
        if (typeof p.etat === 'string') pont.etat = p.etat.slice(0, 200);
        if (typeof p.version === 'string') pont.version = p.version.slice(0, 20);
        if (reg.actif && p.textes) ajouter(p.textes);
        return { actif: reg.actif };
      } },
      // Pour essayer une commande sans parler (Réglages > Tablette > Commande vocale)
      essai: { label: 'Essayer une commande', run: async ({ texte }) => { ajouter(texte); return { n }; } },
      reglages: { label: 'Réglages', run: async (p) => {
        if (typeof p.actif === 'boolean') { reg.actif = p.actif; sauver(); }
        return reg;
      } },
    },
    async status() {
      const enLigne = Date.now() - pont.vu < 20000;
      return { actif: reg.actif, n, phrases: phrases.slice(-5), pont: { enLigne, etat: enLigne ? pont.etat : '', version: pont.version } };
    },
  };
};
