// Ciné : notre app de films pour la télé (page /cine/). Les films viennent du Jellyfin de la Z200.
// Ce plugin garde l'accès à Jellyfin (dans cine.json) : la télé n'a jamais de mot de passe à taper, et ne voit pas la clé.
// Réglage possible dans config.json : "cine": { "jellyfin": "http://127.0.0.1:8096" }
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const commande = require('../../outils/commande');

const ROOT = path.join(__dirname, '..', '..');
const FICHIER = path.join(ROOT, 'cine.json');
const titres = require('./titres');
const bandes = require('./bandes');
const { decrire: nommerPistes } = require('./pistes');
const PLACES = path.join(ROOT, 'cine-places.json');
const QUEBEC = path.join(ROOT, 'cine-quebec.json');
// La version montrée dans Ciné : le numéro du dernier changement fusionné et sa date. Lue au démarrage, comme le reste du code.
let versionCine = '';
execFile(commande('git'), ['log', '-1', '--date=format-local:%Y-%m-%d %H:%M', '--format=%cd %s'], { cwd: ROOT, timeout: 10000 }, (err, sortie) => {
  if (err) { console.error('[cine] version : ' + err.message); return; }
  const numero = /\(#(\d+)\)\s*$/.exec(sortie);
  versionCine = 'Version ' + (numero ? numero[1] + ' · ' : '') + sortie.slice(0, 16);
});
const JOURNAL_DVD = '/var/lib/copie-dvd/journal.txt';
const ID = /^[0-9a-f]{32}$/i;
const IMAGES = new Set(['Primary', 'Backdrop', 'Logo', 'Thumb']);
// Seulement la lecture d'un film : rien d'autre de Jellyfin n'est accessible par ici
const FLUX = [
  /^\/videos\/[0-9a-f-]{32,36}\/(stream|master\.m3u8|main\.m3u8)$/i,
  /^\/videos\/[0-9a-f-]{32,36}\/hls1\/main\/-?\d+\.ts$/i,
  /^\/videos\/[0-9a-f-]{32,36}\/[0-9a-f-]{32,36}\/subtitles\/\d+\/0\/stream\.vtt$/i,
];
const SEC = 1e7;   // Jellyfin compte en dixièmes de microseconde

class Deconnecte extends Error {}

function idValide(id) {
  if (!ID.test(String(id))) throw new Error('Film inconnu');
  return String(id);
}

// L'âge conseillé, écrit au long : « CA-14A » ou « FR-12 » se lit mal, et un chiffre seul ressemble à une note
const POUR_TOUS = new Set(['G', 'TP', 'U', 'AL', 'E', 'C', '0', 'TV-G', 'TV-Y']);
const PARENTS = new Set(['PG', 'TV-PG']);
const ADULTES = { R: '17 ans et +', 'CA-R': '18 ans et +', A: '18 ans et +', 'TV-MA': '18 ans et +' };
function age(brut) {
  const c = String(brut || '').trim().toUpperCase();
  const sansPays = c.replace(/^(?!TV-|PG-|NC-)[A-Z]{2,4}-/, '');
  if (POUR_TOUS.has(sansPays)) return 'Pour tous';
  if (PARENTS.has(sansPays)) return 'Avec un parent';
  if (ADULTES[c] || ADULTES[sansPays]) return ADULTES[c] || ADULTES[sansPays];
  const ans = /\d+/.exec(sansPays);
  return ans ? Number(ans[0]) + ' ans et +' : '';
}

function film(x) {
  const u = x.UserData || {};
  const images = x.ImageTags || {};
  return {
    id: x.Id,
    titre: x.Name,
    annee: x.ProductionYear || 0,
    duree: Math.round((x.RunTimeTicks || 0) / SEC),
    genres: x.Genres || [],
    resume: (x.Overview || '').replace(/ ([:;!?»])/g, '\u00a0$1'),
    note: x.CommunityRating || 0,
    classement: age(x.OfficialRating),
    ajoute: x.DateCreated || '',
    position: Math.round((u.PlaybackPositionTicks || 0) / SEC),
    vu: !!u.Played,
    quand: u.LastPlayedDate || '',
    affiche: images.Primary || '',
    capture: (x.PrimaryImageAspectRatio || 0) > 1,   // pas une vraie affiche : une image prise dans le film
    fond: (x.BackdropImageTags || [])[0] || '',
    // Le titre dessiné est souvent en anglais : on le montre seulement si c'est le même titre
    logo: titres.simple(x.OriginalTitle || x.Name) === titres.simple(x.Name) ? images.Logo || '' : '',
    // Pour la recherche : le titre d'origine, et le nom que le film porte sur la tour
    original: x.OriginalTitle || '',
    dossier: path.basename(path.dirname(x.Path || '')),
    slogan: (x.Taglines || [])[0] || '',
    tmdb: x.ProviderIds?.Tmdb || '',
    propre: titres.nettoyer(x.Name).titre,   // pour commencer la recherche du vrai titre
  };
}

const CODECS_VIDEO = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);
const CODECS_AUDIO = new Set(['aac', 'mp3', 'opus', 'flac', 'vorbis', 'ac3', 'eac3']);
const garder = (liste, permis) => (Array.isArray(liste) ? liste : []).filter(c => permis.has(c)).join(',');

function profil(video, audio, dessiner) {
  return {
    MaxStreamingBitrate: 120000000,
    DirectPlayProfiles: [{ Type: 'Video', Container: 'mp4,m4v,mov,mkv,webm', VideoCodec: video, AudioCodec: audio }],
    TranscodingProfiles: [{ Type: 'Video', Container: 'ts', Protocol: 'hls', Context: 'Streaming', VideoCodec: 'h264', AudioCodec: 'aac,mp3', MaxAudioChannels: '2', MinSegments: 1, BreakOnNonKeyFrames: false }],
    CodecProfiles: [{ Type: 'Video', Codec: 'h264', Conditions: [{ Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'high|main|baseline|constrained baseline', IsRequired: false }] }],
    SubtitleProfiles: [
      { Format: 'vtt', Method: 'External' },
      // Jellyfin choisit parfois des sous-titres de lui-même : on les dessine dans l'image seulement s'ils sont demandés
      ...['dvdsub', 'dvbsub', 'pgssub'].map(Format => ({ Format, Method: dessiner ? 'Encode' : 'External' })),
    ],
  };
}

// Ce que chaque sorte de ligne du journal des DVD veut dire. Le journal mêle la copie et la conversion : un disque
// remis dans le lecteur peut écrire une erreur pendant une conversion, donc la dernière ligne ne suffit pas.
const LIGNE_DVD = /^(\d\S+) (\S+) {2}(.+)$/u;
const FIN_CONVERSION = /(?:est complet dans Jellyfin|❌ La conversion a raté)/u;
const SANS_EFFET = /^(🍿|⚠️|🗑)/u;

function dvdEnCours(lignes) {
  let copie = null;
  let conversion = null;
  for (const ligne of lignes) {
    const m = LIGNE_DVD.exec(ligne);
    if (!m) continue;   // la suite d'un message d'erreur
    const vu = { quand: new Date(m[1] + 'T' + m[2]).getTime(), texte: m[3].replace(/^\S+ /u, '').replace(/…$/u, '') };
    if (m[3].startsWith('⏳')) conversion = vu;
    else if (m[3].startsWith('📀')) copie = vu;
    else if (FIN_CONVERSION.test(m[3])) conversion = null;
    else if (!SANS_EFFET.test(m[3])) copie = null;
  }
  // Une conversion prend quelques heures au plus : une vieille ligne veut dire que la tour a été fermée en chemin
  const recent = x => x && Date.now() - x.quand < 24 * 3600e3;
  return [conversion, copie].find(recent)?.texte || '';
}

module.exports = (cfg) => {
  if (fs.existsSync('/system/build.prop')) return null;   // pas sur la tablette Android
  const base = new URL(cfg.jellyfin || 'http://127.0.0.1:8096');   // NOSONAR : Jellyfin roule sur la même machine
  const agent = new http.Agent({ keepAlive: true });

  let reg = { appareil: '', cle: '', utilisateur: '', nom: '' };
  try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) { /* premier départ */ }
  const sauver = () => fs.writeFileSync(FICHIER, JSON.stringify(reg), { mode: 0o600 });
  if (!reg.appareil) { reg.appareil = 'cine-' + crypto.randomBytes(8).toString('hex'); sauver(); }

  const entete = () => `MediaBrowser Client="Cine", Device="Tele", DeviceId="${reg.appareil}", Version="1"` + (reg.cle ? `, Token="${reg.cle}"` : '');

  function demander(methode, chemin, corps, attente = 20000) {
    return new Promise((resolve, reject) => {
      const data = corps ? JSON.stringify(corps) : '';
      const headers = { Authorization: entete(), Accept: 'application/json' };
      if (corps) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
      const req = http.request({ host: base.hostname, port: base.port || 80, method: methode, path: chemin, agent, headers, timeout: attente }, res => {
        const morceaux = [];
        res.on('data', c => morceaux.push(c));
        res.on('end', () => {
          if (res.statusCode === 401) return reject(new Deconnecte('Ciné n\'est plus branché à Jellyfin'));
          if (res.statusCode === 403) return reject(new Error('Ton compte Jellyfin n\'a pas le droit de faire ça'));
          if (res.statusCode >= 400) return reject(new Error(`Jellyfin a répondu ${res.statusCode}`));
          const texte = Buffer.concat(morceaux).toString('utf8');
          try { resolve(texte ? JSON.parse(texte) : null); } catch (e) { reject(new Error('Réponse de Jellyfin illisible')); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('Jellyfin ne répond pas')));
      req.on('error', reject);
      req.end(data);
    });
  }


  // ---- Connexion rapide : la télé montre un code, alexy l'accepte dans Jellyfin ----
  let demandeCode = null;   // { secret, code, quand }
  async function etat() {
    let infos;
    try { infos = await demander('GET', '/System/Info/Public'); }
    catch (e) { return { etape: 'injoignable' }; }
    if (!infos.StartupWizardCompleted) return { etape: 'compte', port: Number(base.port) || 80 };
    if (reg.cle) {
      try { await demander('GET', '/Users/Me'); return { etape: 'pret', nom: reg.nom }; }
      catch (e) {
        if (!(e instanceof Deconnecte)) return { etape: 'injoignable' };
        reg.cle = ''; sauver();
      }
    }
    if (demandeCode) {
      try {
        const r = await demander('GET', '/QuickConnect/Connect?secret=' + encodeURIComponent(demandeCode.secret));
        if (r.Authenticated) {
          const a = await demander('POST', '/Users/AuthenticateWithQuickConnect', { Secret: demandeCode.secret });
          Object.assign(reg, { cle: a.AccessToken, utilisateur: a.User.Id, nom: a.User.Name });
          demandeCode = null; sauver();
          return { etape: 'pret', nom: reg.nom };
        }
      } catch (error) {
        console.log(`[cine] code expiré, on en demande un autre (${error.message})`);
        demandeCode = null;
      }
    }
    if (!demandeCode) {
      const q = await demander('POST', '/QuickConnect/Initiate');
      demandeCode = { secret: q.Secret, code: q.Code };
    }
    return { etape: 'code', code: demandeCode.code, port: Number(base.port) || 80 };
  }

  // ---- La place dans chaque film ----
  // Jellyfin l'oublie dans les 5 premiers et les 10 derniers pour cent d'un film : on la garde aussi ici
  let places = {};
  try { places = JSON.parse(fs.readFileSync(PLACES, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') console.warn('[cine] places illisibles :', error.message); }
  function garderPlace(id, position) {
    if (position === null) delete places[id];
    else places[id] = { position: Math.round(position), quand: new Date().toISOString() };
    try {
      fs.writeFileSync(PLACES + '.tmp', JSON.stringify(places));
      fs.renameSync(PLACES + '.tmp', PLACES);   // d'un seul coup, même si la tour s'éteint
    } catch (error) { console.warn('[cine] place non gardée :', error.message); }
  }
  // Le film avec notre place, sauf s'il a été regardé ailleurs (Astra, le site de Jellyfin) depuis
  function filmPlace(x) {
    const f = film(x);
    const p = places[f.id];
    if (!p || (f.quand && Date.parse(f.quand) > Date.parse(p.quand) + 60e3)) return f;
    return { ...f, position: p.position, quand: p.quand };
  }

  // ---- Films ----

  // Une copie ou une conversion de DVD en cours (voir serveur/dvd)
  function dvd() {
    let lignes;
    try {
      lignes = fs.readFileSync(JOURNAL_DVD, 'utf8').trim().split('\n').slice(-60);
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('[cine] journal des DVD :', error.message);
      return '';   // la copie des DVD n'est pas installée
    }
    return dvdEnCours(lignes);
  }

  async function films() {
    const champs = 'Overview,Genres,DateCreated,PrimaryImageAspectRatio,ProviderIds,OriginalTitle,Taglines,MediaStreams,Settings,Path';
    const r = await demander('GET', `/Items?userId=${reg.utilisateur}&recursive=true&includeItemTypes=Movie,Video&mediaTypes=Video&fields=${champs}&sortBy=SortName&limit=2000&enableTotalRecordCount=false`);
    const items = sansEffaces(r.Items);
    reconnaitre(items).catch(error => console.warn('[cine] recherche des titres :', error.message));
    return { films: items.map((x, i, tous) => ({ ...filmPlace(x), version: version(x, tous) })), dvd: dvd(), versionCine };
  }

  // Le même film copié dans deux langues : on montre laquelle est laquelle
  function version(x, tous) {
    const numero = x.ProviderIds?.Tmdb;
    if (!numero || tous.filter(y => y.ProviderIds?.Tmdb === numero).length < 2) return '';
    const audio = pistes(x, x.Id).audio;
    return audio.length ? audio[0].nom : '';
  }

  // ---- Titres, affiches et descriptions ----
  // Jellyfin va chercher les détails sur TheMovieDb ; ici on lui dit de quel film il s'agit

  async function chercherLangue(id, titre, annee, langue) {
    const r = await demander('POST', '/Items/RemoteSearch/Movie', { ItemId: id, SearchInfo: { Name: titre, Year: annee || undefined, MetadataLanguage: langue } });
    return (r || []).filter(x => x.ProviderIds?.Tmdb).map(x => ({
      id: x.ProviderIds.Tmdb, nom: x.Name, noms: [x.Name], annee: x.ProductionYear || 0, resume: x.Overview || '',
      image: (x.ImageUrl || '').replace('/original/', '/w342/'),
    }));
  }
  // Les titres du Québec (« Boréal Express »), sinon ceux de la France (« Le Pôle express »).
  // Sans description en fr-CA, TheMovieDb n'a pas de version québécoise et rend le titre original.
  const quebecois = new Set();
  async function chercherFilms(id, titre, annee) {
    const [ca, fr] = await Promise.all([chercherLangue(id, titre, annee, 'fr-CA'), chercherLangue(id, titre, annee, 'fr')]);
    const parId = new Map(ca.map(f => [f.id, f]));
    return fr.map(f => {
      const q = parId.get(f.id);
      if (!q?.resume) return f;
      quebecois.add(f.id);
      return { ...q, noms: [q.nom, f.nom], image: q.image || f.image };
    });
  }

  async function modifier(id, changer) {
    const x = await demander('GET', `/Items/${id}?userId=${reg.utilisateur}`);
    changer(x);
    await demander('POST', `/Items/${id}`, x);
  }

  // Le fichier et son dossier ne bougent pas : seule la fiche dans Jellyfin change
  async function choisir({ id, tmdb }) {
    idValide(id);
    if (!/^\d{1,9}$/.test(String(tmdb))) throw new Error('Film inconnu');
    await modifier(id, x => {
      x.PreferredMetadataLanguage = quebecois.has(String(tmdb)) ? 'fr-CA' : 'fr';
      x.LockedFields = (x.LockedFields || []).filter(c => c !== 'Name');
    });
    // Les images sont prises en pleine qualité : ça peut être long pendant une conversion
    await demander('POST', `/Items/RemoteSearch/Apply/${id}?replaceAllImages=true`, { ProviderIds: { Tmdb: String(tmdb) }, SearchProviderName: 'TheMovieDb' }, 120000);
    return details(id);
  }

  // Une vidéo de famille n'est pas sur internet : on garde juste le titre écrit
  async function nommer({ id, titre }) {
    idValide(id);
    const nom = String(titre || '').trim().slice(0, 150);
    if (!nom) throw new Error('Écris un titre');
    await modifier(id, x => {
      x.Name = nom;
      x.LockedFields = [...new Set([...(x.LockedFields || []), 'Name'])];
    });
    return details(id);
  }

  // Les films que Jellyfin n'a pas reconnus à cause de l'étiquette du DVD : un seul essai par titre, et seulement si c'est sûr
  const essayes = new Set();
  let enRecherche = false;
  async function reconnaitre(items) {
    if (enRecherche) return;
    enRecherche = true;
    try {
      await enFrancais(items);
      for (const x of items) {
        const { titre, annee } = titres.nettoyer(x.Name);
        const long = (x.RunTimeTicks || 0) / SEC >= 40 * 60;
        if (!titre || !long || x.ProviderIds?.Tmdb || (x.LockedFields || []).includes('Name') || essayes.has(x.Id + titre)) continue;
        const bon = await pareil(x.Id, titre, annee);
        essayes.add(x.Id + titre);
        if (bon) await choisir({ id: x.Id, tmdb: bon.id });
      }
    } finally { enRecherche = false; }
  }
  // Un film que Jellyfin a reconnu tout seul : on reprend sa fiche une fois, avec le titre et la description du Québec
  async function enFrancais(items) {
    for (const x of items) {
      const numero = x.ProviderIds?.Tmdb;
      if (!numero || x.PreferredMetadataLanguage || (x.LockedFields || []).includes('Name') || essayes.has(x.Id)) continue;
      essayes.add(x.Id);
      await chercherFilms(x.Id, x.OriginalTitle || x.Name, x.ProductionYear);   // dit s'il y a une version québécoise
      await choisir({ id: x.Id, tmdb: numero });
    }
  }
  async function pareil(id, titre, annee) {
    const voulu = titres.simple(titre);
    const fr = await chercherFilms(id, titre, annee);
    const bon = fr.find(f => f.noms.some(n => titres.simple(n) === voulu));
    if (bon || !fr.length) return bon;
    // Le DVD porte souvent le titre anglais
    return (await chercherLangue(id, titre, annee, 'en')).find(f => titres.simple(f.nom) === voulu);
  }

  // ---- Bande-annonce ----
  const annonces = new Map();   // numéro TheMovieDb -> vidéos trouvées, jusqu'au prochain redémarrage
  async function bande({ id }) {
    const x = await demander('GET', `/Items/${idValide(id)}?userId=${reg.utilisateur}`);
    const numero = x.ProviderIds?.Tmdb;
    if (!numero) throw new Error('Trouve d’abord le vrai titre du film');
    if (annonces.has(numero)) return annonces.get(numero);
    // La vidéo peut porter le titre de la France, celui du Québec ou celui en anglais
    const original = x.OriginalTitle || x.Name;
    const nomEn = async langue => {
      try { return (await chercherLangue(id, original, x.ProductionYear, langue)).find(f => f.id === numero)?.nom; } catch { return ''; }
    };
    const [fr, ca, en] = await Promise.all(['fr', 'fr-CA', 'en'].map(nomEn));
    const uniques = noms => [...new Map(noms.filter(Boolean).map(n => [titres.simple(n), n])).values()];
    const { videos, complet } = await bandes.chercher({
      francais: uniques([fr, x.Name, ca]),
      anglais: uniques([en, original]),
      annee: x.ProductionYear || 0,
      connues: (x.RemoteTrailers || []).map(t => ({ id: /[?&]v=([\w-]{11})/.exec(t.Url || '')?.[1], titre: t.Name || '' })).filter(t => t.id),
    });
    if (complet) annonces.set(numero, videos);
    return videos;
  }

  async function details(id) {
    const x = await demander('GET', `/Items/${idValide(id)}?userId=${reg.utilisateur}`);
    const gens = x.People || [];
    const noms = type => gens.filter(p => p.Type === type).map(p => p.Name);
    const source = (x.MediaSources || [])[0] || {};
    return Object.assign(filmPlace(x), {
      realisation: noms('Director').slice(0, 2),
      acteurs: gens.filter(p => p.Type === 'Actor').slice(0, 7).map(p => ({ id: p.Id, nom: p.Name, role: p.Role || '', photo: p.PrimaryImageTag || '' })),
      taille: source.Size || 0,
      pistes: pistes(source, x.Id),
    });
  }

  function pistes(source, id) {
    const flux = source.MediaStreams || [];
    const video = flux.find(s => s.Type === 'Video') || {};
    return {
      audio: nommerPistes(source, 'Audio', quebec[id]),
      // Les sous-titres d'un DVD sont des images : la tour doit les dessiner dans le film. Elle suit en format DVD, pas en HD.
      sousTitres: nommerPistes(source, 'Subtitle').filter(s => s.texte || (video.Width || 0) <= 1024),
      audioDefaut: source.DefaultAudioStreamIndex,
      source: source.Id,
    };
  }

  // La piste du Québec, marquée à la main quand le fichier ne le dit pas : { film: numéro de la piste }
  let quebec = {};
  try { quebec = JSON.parse(fs.readFileSync(QUEBEC, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') console.warn('[cine] pistes du Québec illisibles :', error.message); }
  async function marquerQuebec({ id, piste }) {
    const { audio } = (await details(id)).pistes;
    if (piste !== null && !audio.some(a => a.index === piste && a.langue === 'fr')) throw new Error('Cette piste n’est pas en français');
    const cle = idValide(id).toLowerCase();
    if (piste === null) delete quebec[cle];
    else quebec[cle] = piste;
    garderQuebec();
    return (await details(id)).pistes;
  }
  function garderQuebec() {
    fs.writeFileSync(QUEBEC + '.tmp', JSON.stringify(quebec));
    fs.renameSync(QUEBEC + '.tmp', QUEBEC);
  }

  // ---- Supprimer ----
  // Les films sont à root : copie-dvd (serveur/dvd) les efface, après avoir vérifié que c'est bien un film du disque des films
  function effacer(chemin) {
    return new Promise((resolve, reject) => {
      const p = execFile(commande('sudo'), ['-n', '/usr/local/bin/copie-dvd', 'supprimer'], { timeout: 120000 }, (err, sortie, erreurs) => {
        if (!err) {
          try { resolve(JSON.parse(sortie.trim().split('\n').at(-1)).libere); } catch { reject(new Error('La tour a mal répondu. Regarde si le film est encore là.')); }
          return;
        }
        const texte = String(erreurs).trim();
        console.error('[cine] supprimer :', texte || err.message);
        if (!texte || texte.startsWith('sudo:')) reject(new Error('La tour n’a pas encore la permission d’effacer. Relance l’installation des DVD.'));
        else reject(new Error(texte.split('\n').at(-1)));
      });
      p.stdin.on('error', () => { /* sudo a refusé avant de lire : l'erreur arrive au-dessus */ });
      p.stdin.end(chemin);
    });
  }
  // Jellyfin prend un moment à remarquer qu'un film est parti : d'ici là, on le cache
  const effaces = new Set();
  async function supprimer({ id }) {
    const x = await demander('GET', `/Items/${idValide(id)}?userId=${reg.utilisateur}`);
    if (!x.Path) throw new Error('Jellyfin ne sait pas où est ce film');
    const libere = await effacer(x.Path);
    effaces.add(x.Id);
    garderPlace(x.Id, null);
    if (quebec[x.Id] !== undefined) { delete quebec[x.Id]; garderQuebec(); }
    demander('POST', '/Library/Media/Updated', { Updates: [{ Path: x.Path, UpdateType: 'Deleted' }] })
      .catch(error => console.warn('[cine] Jellyfin va le voir plus tard :', error.message));
    return { libere };
  }
  function sansEffaces(items) {
    const la = new Set(items.map(x => x.Id));
    for (const id of effaces) if (!la.has(id)) effaces.delete(id);   // Jellyfin l'a oublié : le même DVD pourra revenir
    return items.filter(x => !effaces.has(x.Id));
  }

  // ---- Lecture ----

  // Jellyfin met la clé dans les adresses qu'il donne : on l'enlève, le relais la remet
  const sansCle = u => u.replace(/([?&])(?:api_key|apikey)=[^&\s"]*&?/gi, '$1').replace(/[?&](?=$|["\s])/g, '');

  async function lecture({ id, video, audio, piste, sousTitre, direct, position }) {
    idValide(id);
    const infos = await details(id);
    const p = infos.pistes;
    const choisie = Number.isInteger(piste) ? piste : p.audioDefaut;
    // Un navigateur joue seulement la première piste audio d'un fichier : pour une autre, la tour refait le contenant
    const premiere = !p.audio.length || choisie === undefined || choisie === p.audio[0].index;
    const st = p.sousTitres.find(s => s.index === sousTitre);
    const auto = direct !== false && premiere && (!st || st.texte);
    const r = await demander('POST', `/Items/${id}/PlaybackInfo?userId=${reg.utilisateur}`, {
      UserId: reg.utilisateur,
      StartTimeTicks: Math.round((position || 0) * SEC),
      MediaSourceId: p.source,   // sans lui, Jellyfin oublie la langue et les sous-titres choisis
      AudioStreamIndex: choisie,
      SubtitleStreamIndex: st ? st.index : -1,
      EnableDirectPlay: auto, EnableDirectStream: auto, EnableTranscoding: true,
      AllowVideoStreamCopy: true, AllowAudioStreamCopy: true, AutoOpenLiveStream: true,
      DeviceProfile: profil(garder(video, CODECS_VIDEO) || 'h264', garder(audio, CODECS_AUDIO) || 'aac,mp3', !!st && !st.texte),
    });
    const s = (r.MediaSources || [])[0];
    if (!s) throw new Error('Jellyfin ne peut pas lire ce film');
    const enDirect = auto && s.SupportsDirectPlay;
    if (!enDirect && !s.TranscodingUrl) throw new Error('Jellyfin ne peut pas lire ce film');
    return {
      film: infos,
      session: r.PlaySessionId,
      source: s.Id,
      type: enDirect ? 'direct' : 'hls',
      url: '/f/cine' + (enDirect ? `/videos/${id}/stream?static=true&mediaSourceId=${encodeURIComponent(s.Id)}` : sansCle(s.TranscodingUrl)),
      piste: choisie,
      sousTitre: st ? st.index : -1,
      vtt: st?.texte ? `/f/cine/videos/${id}/${s.Id}/subtitles/${st.index}/0/stream.vtt` : '',
    };
  }

  async function marquer({ id, vu }) {
    await demander(vu ? 'POST' : 'DELETE', `/UserPlayedItems/${idValide(id)}?userId=${reg.utilisateur}`);
    garderPlace(id, null);
    return null;
  }

  const SUIVI = { debut: '/Sessions/Playing', avance: '/Sessions/Playing/Progress', fin: '/Sessions/Playing/Stopped' };
  async function suivi({ quoi, id, session, source, type, position, pause, piste }) {
    const chemin = Object.hasOwn(SUIVI, quoi) ? SUIVI[quoi] : '';
    if (!chemin) throw new Error('Suivi inconnu');
    if (quoi !== 'debut' && Number(position) > 0) garderPlace(idValide(id), Number(position));
    await demander('POST', chemin, {
      ItemId: idValide(id), PlaySessionId: String(session || ''), MediaSourceId: String(source || ''),
      PositionTicks: Math.max(0, Math.round((Number(position) || 0) * SEC)), IsPaused: !!pause, CanSeek: true,
      AudioStreamIndex: Number.isInteger(piste) ? piste : undefined,
      PlayMethod: type === 'direct' ? 'DirectPlay' : 'Transcode',
    });
    // On arrête la conversion tout de suite, la tour n'a que 2 cœurs
    if (quoi === 'fin' && type !== 'direct') {
      await demander('DELETE', `/Videos/ActiveEncodings?deviceId=${encodeURIComponent(reg.appareil)}&playSessionId=${encodeURIComponent(session || '')}`);
    }
  }

  // ---- Relais : images et vidéo ----
  function relayer(req, res, chemin, cache) {
    const headers = { Authorization: entete() };
    if (req.headers.range) headers.Range = req.headers.range;
    const amont = http.request({ host: base.hostname, port: base.port || 80, method: req.method === 'HEAD' ? 'HEAD' : 'GET', path: chemin, agent, headers }, r => {
      r.on('error', () => res.destroy());   // Jellyfin a coupé en chemin : la télé doit le savoir pour reprendre
      const h = {};
      for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) if (r.headers[k]) h[k] = r.headers[k];
      if (r.statusCode < 400) h['cache-control'] = cache ? 'private, max-age=31536000, immutable' : 'no-store';
      if (!/\.m3u8(\?|$)/i.test(chemin) || r.statusCode >= 400) { res.writeHead(r.statusCode, h); r.pipe(res); return; }
      const morceaux = [];
      r.on('data', c => morceaux.push(c));
      r.on('end', () => {
        const liste = Buffer.from(Buffer.concat(morceaux).toString('utf8').split('\n').map(sansCle).join('\n'));
        delete h['accept-ranges'];
        h['content-length'] = liste.length;
        res.writeHead(r.statusCode, h);
        res.end(liste);
      });
    });
    amont.on('error', () => { if (res.headersSent) res.destroy(); else { res.writeHead(502); res.end('Jellyfin ne répond pas'); } });
    res.on('close', () => amont.destroy());   // la télé a quitté le film ou sauté ailleurs
    amont.end();
  }

  async function fichier(req, res, url) {
    const refuser = () => { res.writeHead(404); res.end('Introuvable'); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return refuser();
    const chemin = url.pathname.slice('/f/cine'.length);
    const image = /^\/image\/([0-9a-f]{32})\/(\w+)$/i.exec(chemin);
    if (image) {
      if (!IMAGES.has(image[2])) return refuser();
      const largeur = Math.min(3840, Math.max(40, Number.parseInt(url.searchParams.get('l'), 10) || 400));
      const tag = encodeURIComponent(url.searchParams.get('tag') || '');
      return relayer(req, res, `/Items/${image[1]}/Images/${image[2]}?maxWidth=${largeur}&quality=96&tag=${tag}`, !!tag);
    }
    if (!FLUX.some(f => f.test(chemin))) return refuser();
    url.searchParams.delete('token');   // le jeton du panneau reste ici
    const q = url.searchParams.toString();
    relayer(req, res, chemin + (q ? '?' + q : ''), false);
  }

  return {
    name: 'Ciné',
    icon: '🎬',
    fichier,
    actions: {
      etat: { label: 'État', run: etat },
      films: { label: 'Films', run: films },
      chercher: { label: 'Chercher un titre', run: ({ id, texte }) => titres.chercher(String(texte || '').slice(0, 100), (t, a, langue) => (langue === 'en' ? chercherLangue : chercherFilms)(idValide(id), t, a, langue)) },
      gens: { label: 'Qui joue dedans', run: ({ ids }) => titres.gens((Array.isArray(ids) ? ids : []).map(String).filter(x => /^\d{1,9}$/.test(x)).slice(0, 6)) },
      choisir: { label: 'Choisir le bon film', run: choisir },
      nommer: { label: 'Changer le titre', run: nommer },
      bande: { label: 'Bande-annonce', run: bande },
      film: { label: 'Film', run: ({ id }) => details(id) },
      lecture: { label: 'Lire un film', run: lecture },
      suivi: { label: 'Suivi de la lecture', run: suivi },
      vu: { label: 'Marquer comme vu', run: marquer },
      supprimer: { label: 'Supprimer un film', run: supprimer },
      quebec: { label: 'Marquer la version du Québec', run: marquerQuebec },
    },
  };
};
