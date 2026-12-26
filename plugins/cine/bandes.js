// Trouver la bande-annonce d'un film sur YouTube : en français d'abord, sinon en anglais. Jamais avec des sous-titres.
// Aucune clé à demander : on lit la page de recherche de YouTube, comme un navigateur.
const { simple } = require('./titres');

const YOUTUBE = 'https://www.youtube.com';
const NAVIGATEUR = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36', 'Accept-Language': 'fr-CA,fr;q=0.9' };
const ID = /^[\w-]{11}$/;

// Ce qui n'est pas la vraie bande-annonce, ou pas dans une langue de la maison
const REFUS = /\b(?:concept\w*|fan ?made|parod\w+|reaction|extrait|scene|making of|behind the scenes|jeu|game|italiano|italian|espanol|spanish|latino|castellano|deutsch|german|dublado|legendado|hindi|tamil|telugu|russian|polski|turkce|vost\w*|sous titres?|subtitles|subbed)\b/;
const ANNONCE = /\b(?:bande annonce|trailer|teaser)\b/;
const SUITE = /^(?:[2-9]|ii|iii|iv|v|vi)$/;
const ECART = 2;   // mots en trop permis au milieu du titre

function secondes(texte) {
  return String(texte || '').split(':').reduce((t, n) => t * 60 + Number(n), 0) || 0;
}

// Le titre du film est-il dans le titre de la vidéo ? Rend les mots autour, ou null
function retirer(video, film) {
  const mots = simple(video).split(' '), voulus = simple(film).split(' ').filter(Boolean);
  if (!voulus.length) return null;
  for (let debut = 0; debut < mots.length; debut++) {
    let i = debut;
    let n = 0;
    while (i < mots.length && n < voulus.length && i - debut - n <= ECART) {
      if (mots[i] === voulus[n]) n++;
      else if (n === 0) break;
      i++;
    }
    // « Flic du mail 2 » n'est pas « Flic du mail »
    if (n === voulus.length) return SUITE.test(mots[i] || '') ? null : [...mots.slice(0, debut), ...mots.slice(i)];
  }
  return null;
}

const langueDe = texte => (/\b(?:bande annonce|vf|vfq|francais|francaise|french)\b/.test(texte) ? 'fr' : 'en');
// Les studios et les chaînes sérieuses mettent la vraie bande-annonce. Ailleurs, c'est parfois quelqu'un qui filme son écran.
const SERIEUX = /\b(?:warner|sony ?pictures\w*|universal|paramount|disney|pixar|20th century|lionsgate|metropolitan|gaumont|pathe|studiocanal|dreamworks|netflix|allocine|filmsactu|rotten tomatoes|movieclips|les films seville|entertainment one)\b/;
const VUES_SURES = 5000;
const FRANCAIS = 20, DOUTEUX = -30;

// { id, langue, note }, ou null si ce n'est pas la bande-annonce de ce film
function juger(video, noms, annee) {
  if (video.duree < 25 || video.duree > 330) return null;
  const autour = noms.map(n => retirer(video.titre, n)).find(Boolean);
  if (!autour) return null;
  const texte = autour.join(' ');
  if (!ANNONCE.test(texte) || REFUS.test(texte)) return null;
  const annees = autour.filter(m => /^(?:19|20)\d\d$/.test(m)).map(Number);
  if (annee && annees.length && !annees.some(a => Math.abs(a - annee) <= 1)) return null;
  const langue = langueDe(texte);
  const officielle = SERIEUX.test(simple(video.chaine));
  // Une vidéo presque jamais vue d'une chaîne inconnue passe après une vraie bande-annonce en anglais
  const sure = officielle || video.vues >= VUES_SURES;
  let note = Math.log10(video.vues + 1) + (langue === 'fr' ? FRANCAIS : 0) + (sure ? 0 : DOUTEUX);
  if (officielle) note += 8;
  else if (video.verifiee) note += 3;
  if (video.duree >= 60) note += 4;
  if (annees.length) note += 1;
  return { id: video.id, langue, note, officielle };
}

function videosDans(noeud, trouvees = []) {
  if (!noeud || typeof noeud !== 'object') return trouvees;
  const v = noeud.videoRenderer;
  const mots = t => (t?.runs || []).map(r => r.text).join('');
  if (v && ID.test(v.videoId)) {
    trouvees.push({
      id: v.videoId, titre: mots(v.title), duree: secondes(v.lengthText?.simpleText), chaine: mots(v.ownerText),
      vues: Number(String(v.viewCountText?.simpleText || '').replace(/\D/g, '')) || 0, verifiee: JSON.stringify(v.ownerBadges || []).includes('VERIFIED'),
    });
  }
  for (const x of Object.values(noeud)) videosDans(x, trouvees);
  return trouvees;
}

const MUET = 'YouTube ne répond pas. Réessaie plus tard.';
async function lirePage(...demande) {
  try {
    const r = await fetch(...demande);
    if (r.ok) return await r.text();
    console.warn('[cine] YouTube a répondu', r.status);
  } catch (error) { console.warn('[cine] YouTube :', error.message); }
  throw new Error(MUET);
}

async function rechercher(texte) {
  const page = await lirePage(`${YOUTUBE}/results?${new URLSearchParams({ hl: 'fr', gl: 'CA', search_query: texte })}`, { headers: NAVIGATEUR, signal: AbortSignal.timeout(10000) });
  const debut = page.indexOf('ytInitialData = ');
  const fin = page.indexOf(';</script>', debut);
  if (debut < 0 || fin < 0) throw new Error(MUET);
  return videosDans(JSON.parse(page.slice(debut + 'ytInitialData = '.length, fin)));
}

// YouTube dit ici si la vidéo existe encore et si elle peut jouer ailleurs que sur son site
async function jouable(id) {
  try {
    const r = await fetch(`${YOUTUBE}/oembed?${new URLSearchParams({ format: 'json', url: `${YOUTUBE}/watch?v=${id}` })}`, { signal: AbortSignal.timeout(5000) });
    return r.ok || r.status >= 500;
  } catch { return true; }   // dans le doute, la page l'essaie
}

// Rend { videos, complet } ; « complet » est faux si une recherche a raté : il y a peut-être mieux à trouver plus tard.
// « francais » et « anglais » : les titres connus du film. « connues » : les vidéos que Jellyfin a déjà pour ce film.
async function chercher({ francais, anglais, annee, connues }) {
  const noms = [...new Set([...francais, ...anglais])];
  const bonnes = new Map();
  const garder = videos => {
    for (const v of videos) {
      const b = juger(v, noms, annee);
      if (b) bonnes.set(b.id, b);
    }
  };
  // Jellyfin sait déjà que c'est le bon film, mais pas si la vidéo est belle : une vraie bande-annonce trouvée passe avant
  for (const v of connues) {
    const texte = simple(v.titre);
    if (!REFUS.test(texte)) bonnes.set(v.id, { id: v.id, langue: langueDe(texte), note: (langueDe(texte) === 'fr' ? FRANCAIS : 0) + 3 });
  }
  const enFrancais = test => [...bonnes.values()].some(b => b.langue === 'fr' && test(b));
  let panne = null;
  const essayer = async texte => {
    try { garder(await rechercher(texte)); } catch (error) { panne = error; }
  };
  for (const nom of francais) {
    if (!enFrancais(b => b.officielle)) await essayer(`${nom} ${annee || ''} bande annonce VF`);
  }
  if (!enFrancais(b => b.note >= FRANCAIS) && anglais.length) await essayer(`${anglais[0]} ${annee || ''} trailer`);
  if (!bonnes.size && panne) throw panne;

  const ordre = [...bonnes.values()].sort((a, b) => b.note - a.note).slice(0, 5);
  const permises = await Promise.all(ordre.map(b => jouable(b.id)));
  return { videos: ordre.filter((_, i) => permises[i]).slice(0, 3).map(({ id, langue }) => ({ id, langue })), complet: !panne };
}

module.exports = { chercher, juger };
