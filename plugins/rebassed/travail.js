// Roule à part du panneau, pour que le panneau reste fluide : node travail.js <analyser|rebasser> <réglages en JSON>. Répond en JSON.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const commande = require('../../outils/commande');
const son = require('./son');
const tag = require('./tag');

const LONG = 15 * 60;       // secondes : une chanson, pas un mix complet
const EXTRAIT = 20;
const BASE = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
os.setPriority(10);         // le panneau et les films passent en premier

function infos(fichier) {
  const r = JSON.parse(execFileSync(commande('ffprobe'), ['-v', 'error', '-show_entries', 'stream=sample_rate,channels:stream_tags:format=duration:format_tags', '-select_streams', 'a:0', '-of', 'json', 'file:' + fichier], { encoding: 'utf8' }));
  const piste = r.streams?.[0];
  if (!piste) throw new Error('Il n\'y a pas de son dans ce fichier.');
  const tags = {};
  for (const [k, v] of Object.entries({ ...piste.tags, ...r.format.tags })) tags[k.toLowerCase()] = v;
  return { hz: Number(piste.sample_rate), duree: Number(r.format.duration) || 0, tags };
}
// Toujours en stéréo, à la vitesse d'origine, et en nombres à virgule : aucune perte
async function lire(fichier, hz) {
  const p = spawn(commande('ffmpeg'), [...BASE, '-i', 'file:' + fichier, '-map', '0:a:0', '-ac', '2', '-ar', String(hz), '-f', 'f32le', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const fini = once(p, 'close'), morceaux = [];
  for await (const m of p.stdout) morceaux.push(m);
  const [code] = await fini, b = Buffer.concat(morceaux), n = Math.floor(b.length / 8);
  if (code || !n) throw new Error('Je n\'ai pas pu lire cette chanson.');
  const g = new Float32Array(n), d = new Float32Array(n);
  for (let i = 0; i < n; i++) { g[i] = b.readFloatLE(i * 8); d[i] = b.readFloatLE(i * 8 + 4); }
  return [g, d];
}
async function ecrire(canaux, hz, options, dest) {
  const p = spawn(commande('ffmpeg'), [...BASE.filter(x => x !== '-nostdin'), '-f', 'f32le', '-ar', String(hz), '-ac', '2', '-i', 'pipe:0', ...options, 'file:' + dest], { stdio: ['pipe', 'ignore', 'inherit'] });
  const fini = once(p, 'close'), LOT = 1 << 18;
  p.stdin.on('error', () => {});      // ffmpeg s'est arrêté : son code de sortie le dira
  for (let a = 0; a < canaux[0].length && p.exitCode === null; a += LOT) {
    const n = Math.min(LOT, canaux[0].length - a), f = new Float32Array(2 * n);
    for (let i = 0; i < n; i++) { f[2 * i] = canaux[0][a + i]; f[2 * i + 1] = canaux[1][a + i]; }
    if (!p.stdin.write(Buffer.from(f.buffer))) await Promise.race([once(p.stdin, 'drain'), fini]);
  }
  p.stdin.end();
  const [code] = await fini;
  if (code) throw new Error('La chanson n\'a pas pu être enregistrée. Le disque est peut-être plein.');
}
const morceau = (canaux, hz, debut) => canaux.map(c => c.slice(Math.round(debut * hz), Math.round((debut + EXTRAIT) * hz)));
const MP3 = ['-c:a', 'libmp3lame', '-b:a', '320k', '-ar', '44100'];

async function analyser({ source }) {
  const { hz, duree, tags } = infos(source);
  if (duree > LONG) throw new Error('C\'est trop long : 15 minutes au maximum.');
  const a = son.analyser(await lire(source, hz), hz);
  if (!a.notes.length) throw new Error('Je ne trouve pas de basse dans cette chanson.');
  return { ...a, titre: tags.title || '', artiste: tags.artist || '' };
}

// Laisse dans dossier : chanson.flac, avant.mp3, apres.mp3 et debut.mp3
async function rebasser({ source, dossier, de, vers, gain, voix, titre, artiste, image }) {
  const { hz, tags } = infos(source), canaux = await lire(source, hz), a = son.analyser(canaux, hz);
  const avant = morceau(canaux, hz, a.fort);
  const force = son.rebasser(canaux, hz, de, vers, gain);
  const r = voix ? tag.poser(canaux, await lire(voix, hz), hz, a.basse) : { canaux, ajout: 0 };
  const { baisse, retenue } = son.plafonner(r.canaux, hz);
  avant.forEach(c => { for (let i = 0; i < c.length; i++) c[i] *= baisse; });    // la voix du chanteur au même volume : on compare seulement les basses
  // Les numéros MusicBrainz sont ceux de l'album d'origine : Jellyfin pourrait mélanger les deux
  const numeros = Object.keys(tags).filter(k => k.startsWith('musicbrainz')).flatMap(k => ['-metadata', k + '=']);
  const pochette = image ? ['-i', 'file:' + image] : [], n = image ? 2 : 1;
  await ecrire(r.canaux, hz, [...pochette, '-i', 'file:' + source, '-map', '0:a', ...(image ? ['-map', '1:v:0', '-c:v', 'copy', '-disposition:v:0', 'attached_pic'] : []),
    '-map_metadata', String(n), '-map_metadata:s:a', '-1', '-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', '-metadata', 'title=' + titre, '-metadata', 'artist=' + artiste, '-metadata', 'album=Rebassed',
    '-metadata', 'track=', '-metadata', 'disc=', '-metadata', 'album_artist=', ...numeros], path.join(dossier, 'chanson.flac'));
  await ecrire(avant, hz, MP3, path.join(dossier, 'avant.mp3'));
  await ecrire(morceau(r.canaux, hz, a.fort + r.ajout), hz, MP3, path.join(dossier, 'apres.mp3'));
  await ecrire(morceau(r.canaux, hz, 0), hz, MP3, path.join(dossier, 'debut.mp3'));
  return { ajout: r.ajout, debut: r.debut, fin: r.fin, basse: a.basse, force, baisse: 20 * Math.log10(baisse), retenue: 20 * Math.log10(retenue), taille: fs.statSync(path.join(dossier, 'chanson.flac')).size };
}

const [quoi, reglages] = process.argv.slice(2);
({ analyser, rebasser })[quoi](JSON.parse(reglages))
  .then(r => process.stdout.write(JSON.stringify(r)))
  .catch(e => { process.stdout.write(JSON.stringify({ erreur: e.message })); process.exitCode = 1; });
