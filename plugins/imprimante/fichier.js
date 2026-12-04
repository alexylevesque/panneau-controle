// Lit le fichier d'impression (.3mf) sur la carte SD de l'imprimante (FTPS implicite, port 990) pour connaître
// le filament prévu par le trancheur : grammes par filament (type + couleur). Marche avec n'importe quelle bobine,
// pas seulement les bobines Bambu à puce. Rien à installer : petit client FTPS et lecteur ZIP maison.
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const zlib = require('zlib');

// Le certificat de l'imprimante est signé par l'autorité de Bambu Lab (fichier repris de l'intégration Home Assistant,
// ha-bambulab, licence MIT). Le nom dans le certificat est le n° de série, pas l'IP : on ne vérifie que la signature.
const CA = (() => { try { return fs.readFileSync(path.join(__dirname, 'bambu-ca.pem')); } catch (e) { return undefined; } })();
const optionsTls = (ip, port, extra) => ({ host: ip, port, ca: CA, rejectUnauthorized: true,
  checkServerIdentity: () => undefined, maxVersion: 'TLSv1.2', ...extra });
const PASV = /(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3})/;

class Ftps {
  constructor(ip) {
    this.ip = ip; this.tampon = ''; this.reponses = []; this.attente = null; this.echec = null;
  }
  ouvrir(code) {
    return new Promise((resolve, reject) => {
      const ctrl = this.ctrl = tls.connect(optionsTls(this.ip, 990, { timeout: 15000 }));
      ctrl.on('error', e => { this.echec = e; reject(e); this.reveiller(); });
      ctrl.on('timeout', () => ctrl.destroy(new Error('L\'imprimante ne répond pas (FTP)')));
      ctrl.on('close', () => { this.echec = this.echec || new Error('Connexion FTP fermée'); this.reveiller(); });
      ctrl.on('data', d => { this.tampon += d.toString('utf8'); this.lireReponses(); });
      ctrl.once('secureConnect', () => this.connexion(code).then(resolve, e => { ctrl.destroy(); reject(e); }));
    });
  }
  async connexion(code) {
    await this.reponse();                                 // 220 bienvenue
    await this.cmd('USER bblp', '3');
    await this.cmd('PASS ' + code, '2');
    await this.cmd('PBSZ 0');
    await this.cmd('PROT P', '2');
    await this.cmd('TYPE I', '2');
  }
  reveiller() { if (this.attente) { const a = this.attente; this.attente = null; a(); } }
  lireReponses() {
    // une réponse finit par une ligne « 123 texte » (les lignes « 123-texte » continuent)
    const lignes = this.tampon.split('\r\n');
    const fin = lignes.slice(0, -1).findIndex(l => /^\d{3} /.test(l));
    if (fin < 0) return;
    const l = lignes[fin];
    this.tampon = lignes.slice(fin + 1).join('\r\n');
    this.reponses.push({ code: +l.slice(0, 3), texte: l.slice(4) });
    this.reveiller();
    this.lireReponses();
  }
  reponse() {
    return new Promise((ok, ko) => {
      const essai = () => {
        if (this.reponses.length) ok(this.reponses.shift());
        else if (this.echec) ko(this.echec);
        else this.attente = essai;
      };
      essai();
    });
  }
  async cmd(c, attendu) {
    this.ctrl.write(c + '\r\n');
    const r = await this.reponse();
    if (attendu && !String(r.code).startsWith(attendu)) { const e = new Error(c.split(' ')[0] + ' : ' + r.code + ' ' + r.texte); e.code = r.code; throw e; }
    return r;
  }
  // Ouvre le canal de données (mode passif, chiffré avec la même session TLS : l'imprimante l'exige)
  async donnees() {
    const m = PASV.exec((await this.cmd('PASV', '2')).texte);
    if (!m) throw new Error('PASV illisible');
    const data = tls.connect(optionsTls(this.ip, +m[5] * 256 + +m[6], { session: this.ctrl.getSession(), timeout: 30000 }));
    await new Promise((ok, ko) => { data.once('secureConnect', ok); data.once('error', ko); });
    return data;
  }
  async transfert(commande, max) {
    const data = await this.donnees();
    const recu = lireTout(data, max);
    const r = await this.cmd(commande);
    if (r.code >= 400) { data.destroy(); const e = new Error(commande + ' : ' + r.code); e.code = r.code; throw e; }
    const contenu = await recu;
    const fin = await this.reponse();
    if (fin.code >= 400) throw new Error('Transfert raté (' + fin.code + ')');
    return contenu;
  }
  telecharger(chemin, max) { return this.transfert('RETR ' + chemin, max); }
  async lister(dossier) {
    try {
      const txt = (await this.transfert('NLST ' + dossier, 1e6)).toString('utf8');
      return txt.split(/\r?\n/).map(x => x.trim()).filter(Boolean).map(x => x.replace(/^.*\//, ''));
    } catch (e) { console.error('[imprimante] liste ' + dossier + ' : ' + e.message); return []; }
  }
  fermer() { try { this.ctrl.end('QUIT\r\n'); } catch (e) { this.ctrl.destroy(); } }
}

function lireTout(data, max) {
  return new Promise((ok, ko) => {
    const morceaux = []; let taille = 0;
    data.on('data', d => {
      taille += d.length;
      if (taille > max) data.destroy(new Error('Fichier trop gros'));
      else morceaux.push(d);
    });
    data.on('error', ko);
    data.on('timeout', () => data.destroy(new Error('Transfert trop long')));
    data.on('close', () => ok(Buffer.concat(morceaux)));
  });
}

async function ftps(ip, code) {
  const f = new Ftps(ip);
  await f.ouvrir(code);
  return f;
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

const attr = (balise, nom) => { const m = new RegExp(String.raw`\b` + nom + '="([^"]*)"').exec(balise); return m ? m[1] : ''; };

// Filament prévu pour la plaque imprimée : [{ type, couleur, g, m }]
function lireFilament(zip, plaque) {
  const xml = dezipper(zip, 'Metadata/slice_info.config');
  if (!xml) throw new Error('Pas d\'infos de tranchage dans le fichier');
  const plaques = String(xml).split('<plate>').slice(1);
  if (!plaques.length) throw new Error('Aucune plaque dans le fichier');
  const choisie = plaques.find(t => { const m = /key="index" value="(\d+)"/.exec(t.replace(/\s+/g, ' ')); return m && +m[1] === plaque; }) || plaques[0];
  const fil = (choisie.match(/<filament\b[^>]*>/g) || []).map(b => ({
    type: attr(b, 'type'), couleur: (attr(b, 'color') || '').slice(0, 7).toLowerCase(),
    g: Math.round((Number.parseFloat(attr(b, 'used_g')) || 0) * 10) / 10, m: Number.parseFloat(attr(b, 'used_m')) || 0,
  })).filter(f => f.g > 0);
  const poidsMeta = /key="weight" value="(\d+(?:\.\d+)?)"/.exec(choisie.replace(/\s+/g, ' '));
  return { filaments: fil, total: poidsMeta ? Math.round(Number.parseFloat(poidsMeta[1]) * 10) / 10 : fil.reduce((a, f) => a + f.g, 0) };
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
  c.forEach(n => { const b = n.replace(/^.*\//, ''); dedans.push(n.includes('/') ? n : null, 'cache/' + b, b); });
  return dedans.filter((x, i, a) => x && a.indexOf(x) === i);
}

async function filamentPrevu({ ip, code, gcodeFile, tache }) {
  const plaque = +((/plate_(\d+)/.exec(String(gcodeFile || '')) || [])[1] || 1);
  const f = await ftps(ip, code);
  try {
    const essais = candidats(gcodeFile, tache);
    let derniere;
    for (const chemin of essais) {
      try { return lireFilament(await f.telecharger('/' + chemin, 80e6), plaque); } catch (e) { derniere = e; }
    }
    // Pas trouvé par le nom : on cherche dans /cache un fichier qui ressemble au nom de la tâche
    const norm = s => String(s || '').toLowerCase().replace(/\.gcode\.3mf$|\.3mf$/, '').replace(/[\s_-]+/g, ' ').trim();
    const liste = (await f.lister('/cache')).filter(n => /\.3mf$/i.test(n) && norm(n) === norm(tache));
    for (const n of liste) {
      try { return lireFilament(await f.telecharger('/cache/' + n, 80e6), plaque); } catch (e) { derniere = e; }
    }
    throw derniere || new Error('Fichier d\'impression introuvable sur la carte SD');
  } finally { f.fermer(); }
}

module.exports = { filamentPrevu, lireFilament, candidats };
