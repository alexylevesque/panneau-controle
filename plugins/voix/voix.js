// Voix apprise : on compare ce qu'on entend à quelques « Hey Pablo » enregistrés par la personne, chez elle.
// Un modèle = les 7 dernières empreintes (560 ms) du mot, tirées d'openWakeWord. Ce ne sont pas des enregistrements.
const EMP = 96, PAS = 7;
const HEY = require('./hey.json');       // « Hey » tout seul, dit par 3 voix de synthèse, de près et de loin
const PAREIL = 0.5;                      // deux « Hey Pablo » de la même personne se ressemblent au moins à ça
const SUR = 0.66, SUR_MARGE = 0.12;      // un exemple appris tout seul doit être plus net : proche des exemples dits exprès, et loin de « Hey »
const MARGE = -0.1;                      // « Hey » et les faux réveils ne doivent pas ressembler beaucoup plus que « Hey Pablo »
// Empreinte moyenne d'une voix qui parle français : on l'enlève pour ne comparer que les différences
const MOYENNE = [-6.68, 14.19, 4.70, -0.86, 7.84, 22.93, 8.98, -5.80, -0.08, 14.15, -18.88, -4.71, 7.95, -3.78, -6.05, 0.82, 3.74, -0.21, 2.75, -13.66, 6.55, 18.02, -12.59, 1.45, -5.84, 15.64, -15.58, 4.01, 5.56, 3.13, -16.90, 13.28, -24.93, -2.45, -13.36, 5.97, 29.86, 16.28, 0.94, 27.15, -4.65, 2.48, 42.98, -15.74, -9.91, -9.28, -16.48, 4.05, 12.03, 3.50, -12.96, 9.09, 12.45, -1.07, -13.22, -15.22, -6.36, 25.28, -18.50, -3.50, 8.54, 5.78, 4.59, -7.21, 22.63, 14.64, -0.14, -12.30, -2.39, -4.45, -0.39, 14.22, 8.23, -7.64, 18.14, 4.74, 2.15, -0.34, -22.15, -30.29, 8.23, 14.28, 15.55, -11.92, 12.89, 1.47, 5.29, -7.50, 3.51, 34.17, 5.49, 22.45, 20.88, -24.01, -0.41, 17.47];

function normaliser(e) {
  const r = new Float32Array(e.length);
  for (let d = 0; d < e.length; d += EMP) {
    let n = 0;
    for (let i = 0; i < EMP; i++) { r[d + i] = e[d + i] - MOYENNE[i]; n += r[d + i] * r[d + i]; }
    n = Math.sqrt(n) || 1;
    for (let i = 0; i < EMP; i++) r[d + i] /= n;
  }
  return r;
}
// Ressemblance moyenne des empreintes, -1 à 1
function ressemblance(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s / PAS;
}

// La meilleure ressemblance avec un des modèles de la liste
const proche = (m, liste) => Math.max(...liste.map(x => ressemblance(m, x)));
const valides = liste => liste.filter(m => m.length === EMP * PAS).map(m => Float32Array.from(m));

class Voix {
  // modeles : le mot appris ; refus : ce qui ne doit pas réveiller (« Hey » de la personne, faux réveils)
  constructor(modeles, refus = []) {
    this.modeles = valides(modeles);
    this.refus = valides(HEY.concat(refus));
    this.repere = Voix.repere(this.modeles);
  }

  // Les dernières empreintes de l'écouteur -> un modèle prêt à comparer
  static extraire(empreintes) { return normaliser(empreintes.slice(-EMP * PAS)); }

  // À quel point les exemples se ressemblent entre eux : dit ce qu'on peut exiger
  static repere(modeles) {
    if (modeles.length < 2) return 1;
    const meilleurs = modeles.map((m, i) => Math.max(...modeles.filter((_, j) => j !== i).map(x => ressemblance(m, x))));
    return meilleurs.reduce((a, b) => a + b, 0) / meilleurs.length;
  }

  // Un exemple appris tout seul est-il vraiment le mot ? Un bout de silence appris par erreur réveille Pablo sans arrêt,
  // et baisse ce qu'on exige pour tout le reste.
  static fiable(modele, expres) {
    const l = valides(expres), [m] = valides([modele]);
    if (!m || !l.length) return !!m;
    const mot = proche(m, l);
    return mot >= SUR && mot - proche(m, valides(HEY)) >= SUR_MARGE;
  }

  // Parmi les exemples dits exprès, un « Hey… » suivi d'une pause a pu être pris pour « Hey Pablo » : « Hey » tout seul
  // le réveillait alors. On garde le plus grand groupe qui se ressemble. « heys » : les intrus qui ressemblent à « Hey ».
  static trier(expres) {
    const l = expres.map(v => Float32Array.from(v));
    if (l.length < 3 || l.some(m => m.length !== EMP * PAS)) return { bons: expres, heys: [] };
    const groupes = l.map(m => l.map(x => ressemblance(m, x) >= PAREIL));
    const taille = g => g.filter(Boolean).length;
    const groupe = groupes.reduce((a, b) => (taille(b) > taille(a) ? b : a));
    if (taille(groupe) * 2 <= l.length) return { bons: expres, heys: [] };   // pas de majorité : on ne sait pas qui a raison
    const hey = valides(HEY);
    return { bons: expres.filter((_, i) => groupe[i]), heys: expres.filter((_, i) => !groupe[i] && proche(l[i], hey) >= PAREIL) };
  }

  // modele (Voix.extraire) -> ressemblance avec le mot appris et avec ce qu'il faut refuser
  comparer(modele) {
    return { mot: this.modeles.length ? proche(modele, this.modeles) : -1, refus: proche(modele, this.refus) };
  }
  // Moins sévère que « score », parce que le modèle du nom doit aussi être d'accord
  static scorePablo({ mot, refus }) {
    if (mot - refus < MARGE) return 0;
    return Math.max(0, Math.min(1, 0.3 + (mot - 0.45) * 6));
  }

  brut(empreintes, liste = this.modeles) {
    return proche(Voix.extraire(empreintes), liste);
  }

  // « Hey Jarvis » : score sur la même échelle que le modèle général (0 à 1, normal = 0,3)
  score(empreintes) {
    if (!this.modeles.length) return 0;
    const mot = this.brut(empreintes);
    const exige = Math.max(0.66, Math.min(0.70, this.repere - 0.08));   // ressemblance qui donne 0,3
    return Math.max(0, Math.min(1, 0.3 + (mot - exige) * 2.5));
  }
}

Voix.PAS = PAS;

module.exports = Voix;
