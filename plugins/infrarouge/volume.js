// Volume en pourcentage pour un appareil qui n'a que « Volume + » et « Volume − » (barre de son, télé).
// Il ne nous dit jamais son volume : le panneau le retient en comptant les appuis. La première fois (ou quand on
// demande 0 % ou 100 %), il va jusqu'au bout, ce qui le remet juste si la vraie télécommande a servi entre-temps.
// Gardé dans la télécommande : t.niveau (en crans, null = inconnu) et t.crans (le chiffre affiché au plus fort).
const CRANS = 32, DE_PLUS = 3;

const PLUS = /^vol(ume)?\.?\s*\+/i, MOINS = /^vol(ume)?\.?\s*[−-]/i;
const appris = (t, re) => t.boutons.find(b => b.code && re.test(b.nom.trim()));
const sens = b => { if (PLUS.test(b.nom.trim())) return 1; return MOINS.test(b.nom.trim()) ? -1 : 0; };
const crans = t => t.crans || CRANS;
const connu = t => typeof t.niveau === 'number';

// appuyer(b) : envoie un appui et attend que l'appareil soit prêt pour le suivant
function creerVolume(appuyer, sauver) {
  const cibles = {};              // id de la télécommande -> où on s'en va, en crans

  // Un appui sur + ou − vient d'être fait
  function compter(t, b) {
    if (connu(t)) t.niveau = Math.max(0, Math.min(crans(t), t.niveau + sens(b)));
  }
  async function presser(t, b, n, encore) {
    for (let i = 0; i < n && encore(); i++) { await appuyer(b); compter(t, b); }
  }

  async function aller(t, cible, encore) {
    const plus = appris(t, PLUS), moins = appris(t, MOINS), max = crans(t);
    const bout = cible === max ? plus : moins;
    if (!connu(t) || cible === 0 || cible === max) {
      await presser(t, bout, max + DE_PLUS, encore);
      if (!encore()) return;
      t.niveau = cible === max ? max : 0;
    }
    const ecart = cible - t.niveau;
    await presser(t, ecart > 0 ? plus : moins, Math.abs(ecart), encore);
  }

  return {
    compter,
    // Une nouvelle demande, ou un appui à la main, remplace celle en cours
    arreter(t) { delete cibles[t.id]; },
    async mettre(t, pour) {
      if (!appris(t, PLUS) || !appris(t, MOINS)) throw new Error('Apprends d\'abord les boutons Volume + et Volume −');
      const cible = { crans: Math.round(pour * crans(t) / 100), pour };
      const encore = () => cibles[t.id] === cible;
      cibles[t.id] = cible;
      try { await aller(t, cible.crans, encore); }
      finally { if (encore()) delete cibles[t.id]; sauver(); }
    },
    // volume : en %, estimé (null = inconnu) ; volumeChange : il est en train d'y aller
    etat(t) {
      if (!appris(t, PLUS) || !appris(t, MOINS)) return { volumeReglable: false, volume: null };
      const c = cibles[t.id];
      let pour = connu(t) ? Math.round(t.niveau * 100 / crans(t)) : null;
      if (c) pour = c.pour;
      return { volumeReglable: true, volume: pour, volumeCrans: crans(t), volumeChange: !!c };
    },
  };
}

module.exports = { creerVolume, sens };
