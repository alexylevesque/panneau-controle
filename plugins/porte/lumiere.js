// La lumière de la porte : s'allume quand ça bouge, seulement pendant les heures choisies, et s'éteint après un temps calme.
// Elle éteint seulement ce qu'elle a allumé. Si quelqu'un éteint la lumière lui-même, elle le laisse tranquille un moment.
const RELIRE = 5000;               // l'interrupteur au mur : on regarde s'il a été touché
const APRES_COMMANDE = 6000;       // la lumière qui change fait bouger l'image : on ne regarde pas pendant ce temps-là
const LAISSER = 5 * 60000;         // éteinte à la main
const REESSAYER = 30000;           // l'interrupteur n'a pas répondu, ou le réveil garde la lumière allumée

const prises = () => (global.panneauPlugins || {}).prises;

// Toutes les lumières Kasa et les prises Smart Life
function liste() {
  const p = prises();
  return p && p.lumieres ? p.lumieres() : [];
}

function dansHeures(reg, d) {
  const m = d.getHours() * 60 + d.getMinutes();
  if (reg.de === reg.a) return true;
  return reg.de < reg.a ? m >= reg.de && m < reg.a : m >= reg.de || m < reg.a;
}

module.exports = reg => {
  let parNous = false, bouge = 0, etaitOn = null, sourd = 0, laisser = 0, attendre = 0, occupe = false, relu = 0, erreur = '';

  function choisie() {
    const l = liste();
    return l.find(x => x.cle === reg.lumiere) || (reg.lumiere ? null : l.find(x => x.genre === 'kasa')) || null;
  }

  function observer(l) {
    if (etaitOn && !l.on) { laisser = Date.now() + LAISSER; parNous = false; }   // éteinte par quelqu'un, pas par nous
    if (l.on && !etaitOn) laisser = 0;
    etaitOn = l.on;
  }

  async function mettre(l, on) {
    occupe = true;
    try {
      await prises().allumer(l, on);
      etaitOn = on; parNous = on; erreur = '';
      sourd = Date.now() + APRES_COMMANDE;
    } catch (e) {
      erreur = e.message; attendre = Date.now() + REESSAYER;
      console.error('[porte] ' + e.message);
    }
    occupe = false;
  }

  // Rend vrai si la lumière vient d'être allumée
  async function mouvement() {
    bouge = Date.now();
    if (!reg.actif || occupe || bouge < laisser || bouge < attendre || !dansHeures(reg, new Date())) return false;
    const l = choisie();
    if (!l || !l.enLigne) return false;
    observer(l);
    if (l.on || Date.now() < laisser) return false;
    await mettre(l, true);
    return parNous;
  }

  async function tic() {
    if (occupe || !(reg.actif || parNous)) return;
    const l = choisie();
    if (!l) return;
    if (l.genre === 'kasa' && Date.now() - relu > RELIRE) { relu = Date.now(); await prises().relireKasa(); return; }
    observer(l);
    if (parNous && reg.minutes && Date.now() - bouge > reg.minutes * 60000 && Date.now() > attendre) await mettre(l, false);
  }
  setInterval(() => { tic().catch(e => console.error('[porte] ' + e.message)); }, 2000);

  return {
    mouvement, liste,
    sourd: () => Date.now() < sourd,
    // Une autre lumière est choisie : ce qu'on savait de l'ancienne ne compte plus
    oublier: () => { parNous = false; etaitOn = null; laisser = 0; attendre = 0; erreur = ''; },
    etat: () => {
      const l = choisie();
      return { cle: l ? l.cle : '', nom: l ? l.nom : '', on: !!(l && l.on), heures: dansHeures(reg, new Date()), laisse: Date.now() < laisser, erreur };
    },
  };
};
