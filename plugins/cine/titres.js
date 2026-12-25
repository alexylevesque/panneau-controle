// Retrouver un film avec son titre, même mal écrit ou tiré de l'étiquette d'un DVD.
// La recherche passe par Jellyfin (TheMovieDb). Wikipédia aide pour les fautes, et Wikidata dit qui a fait le film et qui joue dedans.
const AGENT = { 'User-Agent': 'Cine-maison/1.0 (lecteur de films personnel)' };

// Les mots que les DVD ajoutent au titre
const COUPE = /^(?:disc|disk|disque|dvd|cd)\d*$/;
const DECOR = new Set(['ws', 'fs', 'ff', 'widescreen', 'fullscreen', 'anglais', 'francais', 'english', 'french', 'vf', 'vo', 'vostfr']);
const VIDE = new Set(['video', 'videos', 'film', 'movie', 'titre', 'title', 'sans', 'nom', 'new', 'volume', 'untitled', 'ts', 'copie']);

const simple = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const estAnnee = m => /^(?:19|20)\d\d$/.test(m);

// « The polar express disc 1 » donne « The polar express » ; « Video dvd » ne donne rien
function nettoyer(nom) {
  const mots = String(nom).replace(/[._()[\]]/g, ' ').split(' ').filter(Boolean);
  let fin = mots.findIndex((m, i) => i > 0 && COUPE.test(simple(m)));
  if (fin < 0) fin = mots.length;
  const gardes = mots.slice(0, fin).filter(m => !DECOR.has(simple(m)));
  let annee = 0;
  if (gardes.length > 1 && estAnnee(gardes.at(-1))) annee = Number(gardes.pop());
  const utile = gardes.some(m => { const s = simple(m); return /[a-z]{2}/.test(s) && !VIDE.has(s) && !COUPE.test(s); });
  return { titre: utile ? gardes.join(' ') : '', annee };
}

// Nombre de lettres à changer pour passer d'un mot à l'autre
function distance(a, b) {
  let avant = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const ici = [i];
    for (let j = 1; j <= b.length; j++) ici[j] = Math.min(avant[j] + 1, ici[j - 1] + 1, avant[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    avant = ici;
  }
  return avant[b.length];
}
// De 0 (rien à voir) à 1 (pareil)
function ressemblance(a, b) {
  const x = simple(a), y = simple(b);
  if (!x || !y) return 0;
  const r = 1 - distance(x, y) / Math.max(x.length, y.length);
  return y.startsWith(x) ? Math.max(r, 0.8) : r;
}

// TheMovieDb ne pardonne pas les fautes : il veut tous les mots exacts, sauf le dernier qui peut être seulement commencé.
// On essaie donc sans un mot, puis sans deux, et avec juste le début du dernier.
function variantes(texte) {
  const mots = simple(texte).split(' ').filter(Boolean);
  const sans = (...n) => mots.filter((_, i) => !n.includes(i));
  const groupes = [mots, ...mots.map((_, i) => sans(i))];
  if (mots.length > 3) mots.forEach((_, i) => { for (let j = i + 1; j < mots.length; j++) groupes.push(sans(i, j)); });
  const v = new Set();
  for (const g of groupes) {
    // Seulement des petits mots, comme « le a des » : ça trouverait n'importe quoi
    if (!g.some(m => m.length > 3) && g.length < 3) continue;
    const dernier = g.at(-1);
    v.add(g.join(' '));
    if (dernier.length > 4) v.add([...g.slice(0, -1), dernier.slice(0, Math.max(3, Math.floor(dernier.length * 0.6)))].join(' '));
  }
  if (mots.length === 1) for (let n = mots[0].length - 1; n >= 3; n--) v.add(mots[0].slice(0, n));
  v.delete(simple(texte));
  return [...v].slice(0, 14);
}

async function lire(adresse, params) {
  const demande = () => fetch(adresse + '?' + new URLSearchParams({ ...params, format: 'json' }), { headers: AGENT, signal: AbortSignal.timeout(5000) });
  let r = await demande();
  if (r.status === 429) {   // trop de demandes d'un coup : on laisse souffler
    await new Promise(ok => { setTimeout(ok, 1500); });
    r = await demande();
  }
  if (!r.ok) throw new Error(`${new URL(adresse).hostname} a répondu ${r.status}`);
  return r.json();
}

// « hancok » : Wikipédia propose « Hancock »
async function corriger(texte) {
  const wiki = 'https://fr.wikipedia.org/w/api.php';
  const [proches, plein] = await Promise.allSettled([
    lire(wiki, { action: 'opensearch', search: texte, profile: 'fuzzy', limit: 5 }),
    lire(wiki, { action: 'query', list: 'search', srsearch: texte + ' film', srinfo: 'suggestion', srprop: '', srlimit: 5 }),
  ]);
  const titres = [];
  if (proches.status === 'fulfilled') titres.push(...proches.value[1]);
  if (plein.status === 'fulfilled') titres.push(...plein.value.query.search.map(x => x.title));
  const propres = titres.map(t => t.split(' (')[0]).filter(t => ressemblance(texte, t) >= 0.6);
  return [...new Set(propres)].slice(0, 3);
}

const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const valeurs = (x, p) => (x.claims?.[p] || []).filter(c => c.rank !== 'deprecated').map(c => c.mainsnak.datavalue?.value).filter(Boolean);
const connus = new Map();   // numéro TheMovieDb -> { par, avec }

// Le réalisateur et les deux premiers rôles, pour reconnaître le bon film
async function gens(ids) {
  const manque = ids.filter(id => !connus.has(id));
  if (manque.length) {
    const q = await lire(WIKIDATA, { action: 'query', list: 'search', srsearch: 'haswbstatement:' + manque.map(id => 'P4947=' + id).join('|'), srlimit: 20, srprop: '' });
    const fiches = q.query.search.map(x => x.title);
    if (fiches.length) {
      const { entities } = await lire(WIKIDATA, { action: 'wbgetentities', ids: fiches.join('|'), props: 'claims' });
      const films = Object.values(entities).map(x => ({
        id: String(valeurs(x, 'P4947')[0]), par: valeurs(x, 'P57').slice(0, 1).map(v => v.id), avec: valeurs(x, 'P161').slice(0, 2).map(v => v.id),
      }));
      const qui = [...new Set(films.flatMap(f => [...f.par, ...f.avec]))].slice(0, 50);
      const noms = qui.length ? (await lire(WIKIDATA, { action: 'wbgetentities', ids: qui.join('|'), props: 'labels', languages: 'fr|en|mul' })).entities : {};
      const nom = v => { const l = noms[v]?.labels || {}; return (l.fr || l.mul || l.en)?.value || ''; };
      for (const f of films) connus.set(f.id, { par: f.par.map(nom).filter(Boolean).join(''), avec: f.avec.map(nom).filter(Boolean) });
    }
    for (const id of manque) if (!connus.has(id)) connus.set(id, { par: '', avec: [] });
  }
  return Object.fromEntries(ids.map(id => [id, connus.get(id)]));
}

// Cherche avec les mots tapés, puis avec les corrections si ça ne donne rien de proche.
// « demander(titre, annee, langue) » fait une recherche et rend [{ id, nom, noms, annee, resume, image }].
async function chercher(texte, demander) {
  const { titre, annee } = nettoyer(texte);
  const voulu = titre || String(texte).trim();
  const trouves = new Map();
  const ajouter = (films, note) => films.forEach((f, i) => {
    const n = note(f) - i * 0.005;
    if (!trouves.has(f.id) || trouves.get(f.id).note < n) trouves.set(f.id, { ...f, note: n });
  });
  const pareil = f => Math.max(...f.noms.map(n => ressemblance(voulu, n)));
  const meilleur = () => Math.max(0, ...[...trouves.values()].map(f => f.note));

  // Trouvé avec les mots exacts : bon même si le titre est affiché dans une autre langue
  ajouter(await demander(voulu, annee, 'fr'), f => Math.max(0.75, pareil(f)));
  if (meilleur() < 0.9) {
    const mots = await corriger(voulu);
    const r = await Promise.all(mots.map(m => demander(m, annee, 'fr').then(films => [m, films])));
    for (const [m, films] of r) ajouter(films, f => Math.max(0.95 * ressemblance(voulu, m) * ressemblance(m, f.nom), pareil(f)));
  }
  if (meilleur() < 0.7) {
    // Dans les deux langues : on compare au titre français et au titre anglais, mais on montre le français
    const r = await Promise.all(variantes(voulu).map(v => Promise.all([demander(v, annee, 'fr'), demander(v, annee, 'en')])));
    for (const [fr, en] of r) {
      const anglais = new Map(en.map(f => [f.id, f.nom]));
      ajouter(fr, f => Math.max(pareil(f), ressemblance(voulu, anglais.get(f.id) || '')));
    }
  }
  return [...trouves.values()].filter(f => f.note > 0.45).sort((a, b) => b.note - a.note).slice(0, 8);
}

module.exports = { nettoyer, simple, ressemblance, variantes, chercher, gens };
