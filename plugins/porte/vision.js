// Ce que la caméra de la porte comprend d'une image, sans IA : du calcul simple sur une toute petite image en gris.
// Rien ne sort de la tour, et ça prend presque pas de processeur (la conversion des DVD garde sa vitesse).
const LARG = 96, HAUT = 72;          // image reçue de ffmpeg
const COTE = 6;                      // un bloc : 6 × 6 pixels
const BL = LARG / COTE, BH = HAUT / COTE, NB = BL * BH;
const SL = 24, SH = 32;              // signature de la porte
const PART_LUMIERE = 0.6;            // presque tout change dans le même sens : une lumière, pas une personne
const RESSEMBLE = 0.6, ECART = 0.06; // en dessous, on ne se prononce pas
const NOIR_MOYENNE = 10, NOIR_ECART = 2.5;

function blocs(img) {
  const s = new Float32Array(NB);
  for (let y = 0; y < HAUT; y++) {
    const rang = Math.floor(y / COTE) * BL;
    for (let x = 0; x < LARG; x++) s[rang + Math.floor(x / COTE)] += img[y * LARG + x];
  }
  return s.map(v => v / (COTE * COTE));
}

function dansZone(i, z) {
  const x = (i % BL + 0.5) / BL, y = (Math.floor(i / BL) + 0.5) / BH;
  return x >= z.x && x <= z.x + z.l && y >= z.y && y <= z.y + z.h;
}

// avant, apres : résultats de blocs(). zone : pour regarder seulement la porte.
function mouvement(avant, apres, seuil, zone) {
  const d = apres.map((v, i) => v - avant[i]);
  const plus = d.filter(v => v > seuil).length, moins = d.filter(v => v < -seuil).length;
  if (Math.max(plus, moins) >= PART_LUMIERE * NB) return { bouge: false, lumiere: true };
  // La caméra ajuste sa clarté toute seule : ce qui change partout pareil est enlevé
  const milieu = Array.from(d).sort((a, b) => a - b)[NB >> 1];
  let n = 0;
  d.forEach((v, i) => { if (Math.abs(v - milieu) > seuil && (!zone || dansZone(i, zone))) n++; });
  return { bouge: n >= (zone ? 2 : 3), lumiere: false };
}

// L'allure de la porte dans son cadre, moyenne de plusieurs images pour enlever le grain
function signature(images, z) {
  const v = new Float32Array(SL * SH);
  const x0 = z.x * LARG, y0 = z.y * HAUT, px = z.l * LARG / SL, py = z.h * HAUT / SH;
  for (let j = 0; j < SH; j++) {
    for (let i = 0; i < SL; i++) {
      const x = Math.min(LARG - 1, Math.floor(x0 + (i + 0.5) * px)), y = Math.min(HAUT - 1, Math.floor(y0 + (j + 0.5) * py));
      let s = 0;
      for (const img of images) s += img[y * LARG + x];
      v[j * SL + i] = s / images.length;
    }
  }
  const moyenne = v.reduce((a, b) => a + b, 0) / v.length;
  const ecart = Math.sqrt(v.reduce((a, b) => a + (b - moyenne) * (b - moyenne), 0) / v.length);
  return { v, noir: moyenne < NOIR_MOYENNE || ecart < NOIR_ECART };
}

// Ressemblance de -1 à 1, peu importe si la pièce est plus claire ou plus sombre
function ressemblance(a, b) {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y; }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

// exemples : [{ etat: 'fermee' | 'ouverte', v }]. Rend l'état, ou '' si ce n'est pas assez clair.
function reconnaitre(v, exemples) {
  const meilleur = { fermee: -1, ouverte: -1 };
  exemples.forEach(e => { meilleur[e.etat] = Math.max(meilleur[e.etat], ressemblance(v, e.v)); });
  const { fermee, ouverte } = meilleur;
  if (Math.max(fermee, ouverte) < RESSEMBLE || Math.abs(fermee - ouverte) < ECART) return '';
  return fermee > ouverte ? 'fermee' : 'ouverte';
}

module.exports = { LARG, HAUT, blocs, mouvement, signature, reconnaitre };
