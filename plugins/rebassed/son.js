// Le calcul du son de la machine à rebasser. Aucune dépendance : seulement des nombres.
// 1. Les basses (sous environ 1,6 fois la plus haute note) sont séparées du reste, sans perte : basses + reste = la chanson exacte.
// 2. On suit la note de basse à chaque instant, et on la fait tourner moins vite pour qu'elle tombe aux Hz choisis.
//    La force et la durée de chaque coup ne changent pas : seulement la hauteur. Voix, mélodie et batterie ne sont pas touchées.
// 3. Si le total dépasse le maximum, toute la chanson est baissée un peu. Rien n'est écrasé ni saturé.
const LENT = 700;             // Hz : les basses sont calculées à cette vitesse, 60 fois moins de travail
const BAS = 15, HAUT = 130;   // Hz : où on cherche les notes de basse
const PLAFOND = 0.891;        // -1 dB, pour que le son ne sature pas une fois reconverti par un lecteur
const DEMI_TON = Math.log2(1.0594631);

function blackman(n, i) { const a = 2 * Math.PI * i / (n - 1); return 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a); }
// Filtre passe-bas symétrique : il ne décale aucune fréquence dans le temps
function passeBas(coupe, largeur, hz) {
  const m = Math.ceil(2.75 * hz / largeur), n = 2 * m + 1, h = new Float64Array(n);
  let somme = 0;
  for (let i = 0; i < n; i++) {
    const t = i - m, x = 2 * Math.PI * coupe * t / hz;
    h[i] = (t ? Math.sin(x) / x : 1) * blackman(n, i);
    somme += h[i];
  }
  return h.map(v => v / somme);
}

function ralentir(x, d, h) {
  const m = (h.length - 1) / 2, n = Math.ceil(x.length / d) + 1, y = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const c = k * d - m, a = Math.max(0, -c), b = Math.min(h.length, x.length - c);
    let s = 0;
    for (let j = a; j < b; j++) s += h[j] * x[c + j];
    y[k] = s;
  }
  return y;
}
// Ajoute à x une version accélérée de lent, multipliée par gain
function ajouter(x, lent, d, h, gain) {
  const m = (h.length - 1) / 2, g = gain * d;
  for (let i = 0; i < x.length; i++) {
    let s = 0;
    const fin = Math.min(lent.length - 1, Math.floor((i + m) / d));
    for (let k = Math.max(0, Math.ceil((i - m) / d)); k <= fin; k++) s += lent[k] * h[i - k * d + m];
    x[i] += s * g;
  }
}
// La bande de 0 à « haut » Hz, en nombres complexes : on y lit la force et la note à chaque instant
function bande(lent, haut, hz) {
  const h = passeBas(haut / 2, 40, hz), m = (h.length - 1) / 2, n = lent.length;
  const cos = h.map((v, i) => 2 * v * Math.cos(Math.PI * haut * (i - m) / hz)), sin = h.map((v, i) => 2 * v * Math.sin(Math.PI * haut * (i - m) / hz));
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let a = 0, b = 0;
    for (let j = Math.max(0, k + m - n + 1); j < h.length && j <= k + m; j++) { a += cos[j] * lent[k + m - j]; b += sin[j] * lent[k + m - j]; }
    re[k] = a; im[k] = b;
  }
  return { re, im };
}

function preparer(canaux, hz) {
  const d = Math.max(1, Math.round(hz / LENT)), h = passeBas(hz / d / 2, 300, hz);
  return { d, h, lentHz: hz / d, lents: canaux.map(c => ralentir(c, d, h)) };
}
function moyenne(canaux) {
  const y = new Float64Array(canaux[0].length);
  canaux.forEach(c => { for (let i = 0; i < y.length; i++) y[i] += c[i] / canaux.length; });
  return y;
}
// Lisse avec une fenêtre en cloche
function lisser(x, rayon) {
  const poids = new Float64Array(rayon + 1).map((_, i) => 0.5 + 0.5 * Math.cos(Math.PI * i / (rayon + 1))), y = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let s = 0;
    for (let j = -rayon; j <= rayon; j++) s += (x[i + j] || 0) * poids[Math.abs(j)];
    y[i] = s;
  }
  return y;
}
// La note à chaque instant, en Hz. Les moments forts comptent plus que les moments faibles.
function vitesse(re, im, hz) {
  const n = re.length, a = new Float64Array(n), b = new Float64Array(n), r = Math.round(0.03 * hz);
  for (let k = 1; k < n; k++) {
    a[k] = re[k] * re[k - 1] + im[k] * im[k - 1];
    b[k] = im[k] * re[k - 1] - re[k] * im[k - 1];
  }
  const la = lisser(a, r), lb = lisser(b, r);
  return la.map((v, k) => Math.atan2(lb[k], v) * hz / 2 / Math.PI);
}
function suivre({ re, im }, hz) {
  const n = re.length, force = re.map((v, k) => Math.hypot(v, im[k])), r = Math.round(0.035 * hz);
  let note = vitesse(re, im, hz);
  // On arrête la note trouvée sur place, et on filtre serré autour : ses harmoniques ne la tirent plus vers le haut
  for (let tour = 0; tour < 3; tour++) {
    const a = new Float64Array(n), b = new Float64Array(n);
    for (let k = 0, angle = 0; k < n; k++) {
      angle += 2 * Math.PI * note[k] / hz;
      const c = Math.cos(angle), s = Math.sin(angle);
      a[k] = re[k] * c + im[k] * s; b[k] = im[k] * c - re[k] * s;
    }
    const reste = vitesse(lisser(a, r), lisser(b, r), hz);
    note = note.map((v, k) => Math.max(0, v + reste[k]));
  }
  return { force, note };
}

const NOMS = ['Do', 'Do♯', 'Ré', 'Ré♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
const nomNote = hz => NOMS[((Math.round(12 * Math.log2(hz / 440)) + 69) % 12 + 12) % 12];

// Les 1 à 3 notes où il y a le plus de basse, de la plus grave à la plus haute
function pics(force, note, hz) {
  const PAS = 24, n = Math.ceil(Math.log2(HAUT / BAS) * 12 * PAS / 4), histo = new Float64Array(n), saut = Math.round(0.02 * hz);
  const seuil = 0.1 * centile(force, 0.99);
  for (let k = saut; k < note.length - saut; k++) {
    const f = note[k];
    // Seulement quand la note est stable : un coup de kick qui glisse n'est pas une note
    if (force[k] < seuil || f <= BAS || f >= HAUT || Math.abs(Math.log2(note[k + saut] / note[k - saut])) > DEMI_TON) continue;
    histo[Math.floor(Math.log2(f / BAS) * 12 * PAS / 4)] += force[k] * force[k];
  }
  const lisse = lisser(histo, PAS / 6 + 1), total = histo.reduce((s, v) => s + v, 0);
  const trouves = [], versHz = i => BAS * 2 ** ((i + 0.5) * 4 / 12 / PAS);
  const rang = [...lisse.keys()].filter(i => lisse[i] > 0 && lisse[i] >= (lisse[i - 1] || 0) && lisse[i] > (lisse[i + 1] || 0)).sort((a, b) => lisse[b] - lisse[a]);
  for (const i of rang) {
    if (trouves.length === 3 || lisse[i] < 0.12 * lisse[rang[0]]) break;
    if (trouves.some(t => Math.abs(t - i) < 1.6 * PAS / 4)) continue;
    trouves.push(i);
  }
  return trouves.sort((a, b) => a - b).map(i => {
    let s = 0, c = 0;
    for (let j = i - 5; j <= i + 5; j++) { s += (histo[j] || 0) * versHz(j); c += histo[j] || 0; }
    const f = c ? s / c : versHz(i);
    return { hz: Math.round(f * 10) / 10, note: nomNote(f), part: Math.round(100 * c / total) };
  });
}
function centile(x, p) {
  const pas = Math.max(1, Math.floor(x.length / 50000)), l = [];
  for (let i = 0; i < x.length; i += pas) l.push(x[i]);
  l.sort((a, b) => a - b);
  return l[Math.min(l.length - 1, Math.floor(p * l.length))] || 0;
}
// Le premier vrai coup de basse, en secondes
function debutBasse(force, hz) {
  const seuil = 0.25 * centile(force, 0.95), tenir = Math.round(0.05 * hz);
  let suite = 0;
  for (let k = 0; k < force.length; k++) {
    suite = force[k] > seuil ? suite + 1 : 0;
    if (suite >= tenir) return Math.max(0, (k - tenir) / hz);
  }
  return Infinity;
}

// Jusqu'où vont les basses, selon la note la plus haute
const largeur = note => Math.min(200, Math.max(70, 1.6 * note));

function analyser(canaux, hz) {
  const p = preparer(canaux, hz), graves = moyenne(p.lents);
  let s = suivre(bande(graves, HAUT + 20, p.lentHz), p.lentHz), notes = pics(s.force, s.note, p.lentHz);
  // Une deuxième écoute, plus bas : les harmoniques d'une basse faisaient paraître sa note un peu trop haute
  if (notes.length) {
    s = suivre(bande(graves, largeur(notes[notes.length - 1].hz), p.lentHz), p.lentHz);
    notes = pics(s.force, s.note, p.lentHz);
  }
  // Les 20 secondes où la basse est la plus forte, pour l'écoute avant/après
  const large = Math.round(20 * p.lentHz);
  let somme = 0, mieux = -1, ou = 0;
  for (let k = 0; k < s.force.length; k++) {
    somme += s.force[k] ** 2 - (k >= large ? s.force[k - large] ** 2 : 0);
    if (somme > mieux) { mieux = somme; ou = k; }
  }
  return { notes, basse: debutBasse(s.force, p.lentHz), fort: Math.max(0, ou / p.lentHz - 20), duree: canaux[0].length / hz };
}

// Combien la note f doit être multipliée. Entre deux notes choisies, on glisse de l'une à l'autre.
function rapport(f, de, vers, haut) {
  const n = de.length, r = i => Math.log2(vers[i] / de[i]);
  if (f <= de[0]) return 2 ** r(0);
  for (let i = 1; i < n; i++) if (f < de[i]) return 2 ** (r(i - 1) + (r(i) - r(i - 1)) * Math.log2(f / de[i - 1]) / Math.log2(de[i] / de[i - 1]));
  const plat = 1.12 * de[n - 1];        // un peu plus haut que la dernière note, on revient au son normal
  return f <= plat ? 2 ** r(n - 1) : 2 ** (r(n - 1) * Math.max(0, 1 - (f - plat) / (haut - plat)));
}

// Descend les basses de « de » vers « vers » (Hz), directement dans canaux. gain : en décibels, pour les basses seulement.
function rebasser(canaux, hz, de, vers, gain) {
  const p = preparer(canaux, hz), haut = largeur(de[de.length - 1]);
  const { note } = suivre(bande(moyenne(p.lents), haut, p.lentHz), p.lentHz), g = 10 ** (gain / 20);
  const n = note.length, cos = new Float64Array(n), sin = new Float64Array(n);
  for (let k = 0, angle = 0; k < n; k++) {
    angle += 2 * Math.PI * note[k] * (rapport(note[k], de, vers, haut) - 1) / p.lentHz;
    cos[k] = Math.cos(angle); sin[k] = Math.sin(angle);
  }
  canaux.forEach((c, i) => {
    const b = bande(p.lents[i], haut, p.lentHz);
    ajouter(c, b.re.map((v, k) => g * (v * cos[k] - b.im[k] * sin[k]) - v), p.d, p.h, 1);
  });
}
// Enlève complètement les basses (pour le petit bout ajouté sous la voix)
function sansBasse(canaux, hz) {
  const p = preparer(canaux, hz), f = passeBas(130, 60, p.lentHz);
  canaux.forEach((c, i) => ajouter(c, ralentir(p.lents[i], 1, f), p.d, p.h, -1));
}
function maximum(canaux) {
  let m = 0;
  for (const c of canaux) for (let i = 0; i < c.length; i++) m = Math.max(m, Math.abs(c[i]));
  return m;
}
function plafonner(canaux) {
  const g = Math.min(1, PLAFOND / maximum(canaux));
  if (g < 1) canaux.forEach(c => { for (let i = 0; i < c.length; i++) c[i] *= g; });
  return g;
}

module.exports = { analyser, rebasser, sansBasse, plafonner, maximum, centile, nomNote };
