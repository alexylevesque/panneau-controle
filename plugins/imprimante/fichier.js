// Lit le fichier d'impression (.3mf) sur la carte SD de l'imprimante (FTPS implicite, port 990) pour connaître
// le filament prévu par le trancheur : grammes par filament (type + couleur). Marche avec n'importe quelle bobine,
// pas seulement les bobines Bambu à puce. Rien à installer : petit client FTPS et lecteur ZIP maison.
const tls = require('tls');
const zlib = require('zlib');

function ftps(ip, code) {
  return new Promise((resolve, reject) => {
    const ctrl = tls.connect({ host: ip, port: 990, rejectUnauthorized: false, timeout: 15000 });
    let tampon = '', attente = null;
    const reponses = [];
    function lireReponses() {
      for (;;) {
        const lignes = tampon.split('\r\n');
        // une réponse finit par une ligne « 123 texte » (les lignes « 123-texte » continuent)
        let fin = -1;
        for (let i = 0; i < lignes.length - 1; i++) if (/^\d{3} /.test(lignes[i])) { fin = i; break; }
        if (fin < 0) return;
        const l = lignes[fin];
        tampon = lignes.slice(fin + 1).join('\r\n');
        reponses.push({ code: +l.slice(0, 3), texte: l.slice(4) });
        if (attente) { const a = attente; attente = null; a(); }
      }
    }
    let echec = null;
    function reponse() {
      return new Promise((ok, ko) => {
        const essai = () => {
          if (reponses.length) return ok(reponses.shift());
          if (echec) return ko(echec);
          attente = essai;
        };
        essai();
      });
    }
    ctrl.on('close', () => { echec = echec || new Error('Connexion FTP fermée'); if (attente) { const a = attente; attente = null; a(); } });
    async function cmd(c, attendu) {
      ctrl.write(c + '\r\n');
      const r = await reponse();
      if (attendu && String(r.code)[0] !== attendu) { const e = new Error(c.split(' ')[0] + ' : ' + r.code + ' ' + r.texte); e.code = r.code; throw e; }
      return r;
    }
    async function telecharger(chemin, max) {
      const p = await cmd('PASV', '2');
      const m = p.texte.match(/(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/);
      if (!m) throw new Error('PASV illisible');
      const port = +m[5] * 256 + +m[6];
      const morceaux = []; let taille = 0;
      const data = tls.connect({ host: ip, port, rejectUnauthorized: false, session: ctrl.getSession(), timeout: 30000 });
      const fini = new Promise((ok, ko) => {
        data.on('data', d => { taille += d.length; if (taille > max) { data.destroy(); ko(new Error('Fichier trop gros')); } else morceaux.push(d); });
        data.on('end', ok); data.on('close', ok);
        data.on('error', ko); data.on('timeout', () => data.destroy(new Error('Transfert trop long')));
      });
      fini.catch(() => {});
      await new Promise((ok, ko) => { data.once('secureConnect', ok); data.once('error', ko); });
      const r = await cmd('RETR ' + chemin);
      if (r.code >= 400) { data.destroy(); const e = new Error('Introuvable : ' + chemin); e.code = r.code; throw e; }
      await fini;
      const fin = await reponse();
      if (fin.code >= 400) throw new Error('Transfert raté (' + fin.code + ')');
      return Buffer.concat(morceaux);
    }
    async function lister(dossier) {
      const p = await cmd('PASV', '2');
      const m = p.texte.match(/(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/);
      if (!m) return [];
      let txt = '';
      const data = tls.connect({ host: ip, port: +m[5] * 256 + +m[6], rejectUnauthorized: false, session: ctrl.getSession(), timeout: 15000 });
      const fini = new Promise(ok => { data.on('data', d => (txt += d)); data.on('close', ok); data.on('error', ok); });
      await new Promise((ok, ko) => { data.once('secureConnect', ok); data.once('error', ko); });
      const r = await cmd('NLST ' + dossier);
      if (r.code >= 400) { data.destroy(); return []; }
      await fini; await reponse();
      return txt.split(/\r?\n/).map(x => x.trim()).filter(Boolean).map(x => x.replace(/^.*\//, ''));
    }
    ctrl.on('error', reject);
    ctrl.on('timeout', () => ctrl.destroy(new Error('L\'imprimante ne répond pas (FTP)')));
    ctrl.on('data', d => { tampon += d.toString('utf8'); lireReponses(); });
    ctrl.once('secureConnect', async () => {
      try {
        await reponse();                                 // 220 bienvenue
        await cmd('USER bblp', '3');
        await cmd('PASS ' + code, '2');
        await cmd('PBSZ 0'); await cmd('PROT P', '2'); await cmd('TYPE I', '2');
        resolve({ telecharger, lister, fermer: () => { try { ctrl.end('QUIT\r\n'); } catch (e) { ctrl.destroy(); } } });
      } catch (e) { ctrl.destroy(); reject(e); }
    });
  });
}

// Extrait un fichier d'une archive ZIP (le .3mf en est une)
function dezipper(zip, nom) {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 70000); i--) if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Fichier .3mf illisible');
  const n = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  for (let k = 0; k < n; k++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) break;
    const methode = zip.readUInt16LE(p + 10), taille = zip.readUInt32LE(p + 20);
    const ln = zip.readUInt16LE(p + 28), le = zip.readUInt16LE(p + 30), lc = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const nomFichier = zip.slice(p + 46, p + 46 + ln).toString('utf8');
    if (nomFichier === nom) {
      const debut = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const brut = zip.slice(debut, debut + taille);
      return methode === 0 ? brut : zlib.inflateRawSync(brut);
    }
    p += 46 + ln + le + lc;
  }
  return null;
}

const attr = (balise, nom) => { const m = balise.match(new RegExp('\\b' + nom + '="([^"]*)"')); return m ? m[1] : ''; };

// Filament prévu pour la plaque imprimée : [{ type, couleur, g, m }]
function lireFilament(zip, plaque) {
  const xml = dezipper(zip, 'Metadata/slice_info.config');
  if (!xml) throw new Error('Pas d\'infos de tranchage dans le fichier');
  const plaques = String(xml).split('<plate>').slice(1);
  if (!plaques.length) throw new Error('Aucune plaque dans le fichier');
  const choisie = plaques.find(t => { const m = t.match(/key="index"\s+value="(\d+)"/); return m && +m[1] === plaque; }) || plaques[0];
  const fil = (choisie.match(/<filament\b[^>]*>/g) || []).map(b => ({
    type: attr(b, 'type'), couleur: (attr(b, 'color') || '').slice(0, 7).toLowerCase(),
    g: Math.round((parseFloat(attr(b, 'used_g')) || 0) * 10) / 10, m: parseFloat(attr(b, 'used_m')) || 0,
  })).filter(f => f.g > 0);
  const poidsMeta = choisie.match(/key="weight"\s+value="([\d.]+)"/);
  return { filaments: fil, total: poidsMeta ? Math.round(parseFloat(poidsMeta[1]) * 10) / 10 : fil.reduce((a, f) => a + f.g, 0) };
}

// Noms possibles du fichier sur la carte SD (même logique que l'intégration Home Assistant de Bambu)
function candidats(gcodeFile, tache) {
  const c = [];
  if (gcodeFile && /\.3mf$/i.test(gcodeFile)) c.push(gcodeFile.replace(/^\/+/, ''));
  if (tache && !/[/\\]/.test(tache)) {
    if (/\.3mf$/i.test(tache)) c.push(tache);
    else c.push(tache + '.gcode.3mf', tache + '.3mf');
  }
  const dedans = [];
  c.forEach(n => { const b = n.replace(/^.*\//, ''); dedans.push(n.indexOf('/') > -1 ? n : null, 'cache/' + b, b); });
  return dedans.filter((x, i, a) => x && a.indexOf(x) === i);
}

async function filamentPrevu({ ip, code, gcodeFile, tache }) {
  const plaque = +((String(gcodeFile || '').match(/plate_(\d+)/) || [])[1] || 1);
  const f = await ftps(ip, code);
  try {
    let essais = candidats(gcodeFile, tache);
    let derniere;
    for (const chemin of essais) {
      try { return lireFilament(await f.telecharger('/' + chemin, 80e6), plaque); } catch (e) { derniere = e; }
    }
    // Pas trouvé par le nom : on cherche dans /cache un fichier qui ressemble au nom de la tâche
    const norm = s => String(s || '').toLowerCase().replace(/\.gcode\.3mf$|\.3mf$/, '').replace(/[\s_\-]+/g, ' ').trim();
    const liste = (await f.lister('/cache')).filter(n => /\.3mf$/i.test(n) && norm(n) === norm(tache));
    for (const n of liste) {
      try { return lireFilament(await f.telecharger('/cache/' + n, 80e6), plaque); } catch (e) { derniere = e; }
    }
    throw derniere || new Error('Fichier d\'impression introuvable sur la carte SD');
  } finally { f.fermer(); }
}

module.exports = { filamentPrevu, lireFilament, candidats };
