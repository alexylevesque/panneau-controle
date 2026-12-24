// Reconnaît le nom « Pablo », dit par n'importe qui et avec n'importe quoi devant : « Pablo », « yo Pablo », « ok Pablo ».
// pablo.json : 3 petits réseaux entraînés sur les empreintes d'openWakeWord, avec environ 55 voix de synthèse françaises
// qui disent le nom, et des milliers de phrases sans lui (dont « papa », « tableau », « hey »). Aucun enregistrement dedans.
const RESEAUX = require('./pablo.json').map(r => {
  const poids = new Int8Array(Buffer.from(r.entree.poids, 'base64'));
  return Object.assign({}, r, { poids, echelle: r.entree.echelle, taille: poids.length / r.cache });
});
const ENTREE = 4;                        // les empreintes sont multipliées par ça avant d'entrer dans le réseau

// Plus c'est haut, plus c'est sûr : 0 = une chance sur deux
function reseau(r, e) {
  let total = r.fin;
  for (let n = 0; n < r.cache; n++) {
    let s = 0;
    for (let i = 0, d = n * r.taille; i < r.taille; i++) s += r.poids[d + i] * e[i];
    s = s * r.echelle * ENTREE + r.biais[n];
    if (s > 0) total += s * r.sortie[n];
  }
  return total;
}

// modele : les 7 dernières empreintes (Voix.extraire). Score sur la même échelle que la voix apprise : 0,3 = sensibilité normale
function scoreNom(modele) {
  const sur = RESEAUX.reduce((a, r) => a + reseau(r, modele), 0) / RESEAUX.length;
  return Math.max(0, Math.min(1, 0.075 + 0.15 * sur));
}

module.exports = scoreNom;
