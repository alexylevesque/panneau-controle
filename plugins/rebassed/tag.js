// La voix TAA au début de la chanson, comme le tag d'un DJ : la musique baisse pendant qu'il parle, puis elle repart.
// Il n'y a jamais de basse pendant la voix. Si la basse arrive trop vite, on ajoute une ou deux mesures avant : le vrai début
// de la chanson, sans ses basses et sur son tempo. Ensuite, la chanson joue au complet, sans aucun changement de rythme.
const son = require('./son');
const PAS = 0.005;          // secondes : précision pour chercher le tempo
const BAISSE = 0.32;        // la musique pendant la voix (-10 dB)
const MARGE = 0.1;          // secondes entre la fin de la voix et la basse

function energie(canaux, hz, pas, fin) {
  const m = Math.round(pas * hz), n = Math.floor(Math.min(canaux[0].length, fin * hz) / m), e = new Float64Array(n);
  for (const c of canaux) for (let k = 0; k < n; k++) for (let i = k * m; i < (k + 1) * m; i++) e[k] += c[i] * c[i];
  return e;
}
// Où la musique commence vraiment, en secondes
function depart(canaux, hz) {
  const e = energie(canaux, hz, PAS, 60), seuil = 0.0005 * son.centile(e, 0.95), k = e.findIndex(v => v > seuil);
  return Math.max(0, k - 1) * PAS;
}
// Les coups de la chanson (kick, snare, hats), un nombre par « pas » secondes, et à quel point ils retombent sur eux-mêmes après « ecart » pas
function battements(canaux, hz, pas) {
  // Sans les basses : leurs vagues, plus lentes que PAS, passeraient pour des coups
  const aigus = canaux.map(c => { const y = c.slice(0, 90 * hz); for (let i = y.length - 1; i > 1; i--) y[i] += y[i - 2] - 2 * y[i - 1]; return y; });
  // Un coup : le son monte par rapport aux 10 millisecondes d'avant. Son poids suit sa force, pour que le bruit des cymbales ne brouille pas tout.
  const e = energie(aigus, hz, pas, 90).map(Math.sqrt), n = e.length, coups = new Float64Array(n), avant = Math.max(1, Math.round(0.01 / pas));
  let traine = 0;
  for (let k = 0; k < n; k++) {
    coups[k] = Math.max(0, e[k] - traine);
    traine = Math.max(e[k], traine * Math.exp(-1 / avant / 6));
  }
  const milieu = coups.reduce((s, v) => s + v, 0) / n;
  for (let k = 0; k < n; k++) coups[k] -= milieu;
  return ecart => { let s = 0; for (let k = 0; k + ecart + 1 < n; k++) s += coups[k] * (coups[k + ecart - 1] + 2 * coups[k + ecart] + coups[k + ecart + 1]); return s / Math.max(1, n - ecart); };
}
// La durée d'un temps, en secondes : l'écart où les coups retombent le mieux les uns sur les autres
function tempo(canaux, hz) {
  // Un nombre entier d'échantillons : à 44100 Hz, « 1 milliseconde » n'en est pas tout à fait une
  const large = Math.round(PAS * hz) / hz, petit = Math.round(0.001 * hz) / hz, pareil = battements(canaux, hz, large);
  let mieux = -Infinity, temps = 0.5;
  for (let t = 0.33; t <= 0.9; t += 0.001) {      // de 67 à 180 battements par minute
    const s = [1, 2, 4, 8].reduce((x, m) => x + pareil(Math.round(t * m / large)), 0) * Math.exp(-0.5 * (Math.log2(t / 0.5) / 0.9) ** 2);
    if (s > mieux) { mieux = s; temps = t; }
  }
  // Plus précis : on mesure 16 temps d'un coup, à la milliseconde
  const fin = battements(canaux, hz, petit), centre = Math.round(16 * temps / petit);
  let ou = centre, haut = -Infinity;
  for (let k = centre - 25; k <= centre + 25; k++) { const s = fin(k); if (s > haut) { haut = s; ou = k; } }
  return ou * petit / 16;
}
// Quand la voix finit, sans compter son écho
function finVoix(voix, hz) {
  const e = energie(voix, hz, 0.02, 60), seuil = 0.004 * Math.max(...e);
  let k = e.length - 1;
  while (k > 0 && e[k] < seuil) k--;
  return (k + 1) * 0.02;
}

// Rend la chanson avec la voix. basse : quand la basse commence dans la chanson, en secondes.
function poser(canaux, voix, hz, basse) {
  const parle = finVoix(voix, hz), t0 = depart(canaux, hz), libre = basse - t0;
  let ajout = 0;
  if (libre < parle + 0.15 + MARGE) {
    const temps = tempo(canaux, hz);
    while (4 * temps * ajout + Math.max(0, libre) < parle + MARGE) ajout++;
    ajout = Math.round(4 * temps * ajout * hz);
  }
  const d = Math.round(t0 * hz), fondu = Math.round(0.008 * hz), n = canaux[0].length;
  const sortie = canaux.map(c => {
    const y = new Float32Array(n + ajout);
    y.set(c.subarray(0, d)); y.set(c.subarray(d), d + ajout);
    return y;
  });
  if (ajout) {
    const bout = canaux.map(c => c.slice(d, d + ajout + fondu + hz));
    son.sansBasse(bout, hz);
    bout.forEach((b, i) => { for (let k = 0; k < Math.min(b.length, ajout + fondu); k++) sortie[i][d + k] += b[k] * Math.min(1, k / fondu, (ajout + fondu - k) / fondu); });
  }
  // La voix finit juste avant la basse, ou part tout de suite s'il y a beaucoup de place
  const debut = ajout ? Math.max(0, t0 + ajout / hz + Math.max(0, libre) - MARGE - parle) : t0 + 0.15, fin = debut + parle;
  const fort = Math.min(1, son.maximum(canaux)), v = 0.8 * fort / son.maximum(voix), a = Math.round(debut * hz);
  sortie.forEach((c, i) => {
    for (let k = Math.max(0, Math.round((debut - 0.12) * hz)); k < (fin + MARGE) * hz && k < c.length; k++) {
      const t = k / hz, bas = Math.min(1, (t - debut + 0.12) / 0.12, (fin + MARGE - t) / MARGE);
      c[k] *= 1 - (1 - BAISSE) * bas;
    }
    const w = voix[i % voix.length];
    for (let k = 0; k < w.length && a + k < c.length; k++) c[a + k] += v * w[k];
  });
  return { canaux: sortie, ajout: ajout / hz, debut, fin };
}
module.exports = { poser, tempo };
