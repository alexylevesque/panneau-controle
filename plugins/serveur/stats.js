// Stats en direct de l'ordi qui fait rouler le panneau (ex. la Z200 sous Ubuntu) :
// processeur, mémoire, disque, chaleur, ventilateurs, réseau, allumé depuis.
// Tout est lu dans /proc et /sys, aux 3 secondes. Rien sur Android (la tablette a son propre plugin).
const fs = require('fs');
const os = require('os');
const path = require('path');

const ANDROID = fs.existsSync('/system/build.prop') || /com\.termux/.test(process.env.PREFIX || '');
const ACTIF = process.platform === 'linux' && !ANDROID;

function lire(f) { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return null; } }

let cpuAvant = null, netAvant = null, dernier = null;

function cpu() {
  const l = (lire('/proc/stat') || '').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  if (l.length < 4) return undefined;
  const repos = l[3] + (l[4] || 0), total = l.reduce((a, b) => a + b, 0);
  const avant = cpuAvant; cpuAvant = { repos, total };
  if (!avant || total === avant.total) return undefined;
  return Math.round(100 * (1 - (repos - avant.repos) / (total - avant.total)));
}

function memoire() {
  const m = {};
  (lire('/proc/meminfo') || '').split('\n').forEach(x => { const p = x.match(/^(\w+):\s+(\d+)/); if (p) m[p[1]] = +p[2]; });
  if (!m.MemTotal) return {};
  const dispo = m.MemAvailable !== undefined ? m.MemAvailable : m.MemFree + (m.Cached || 0);
  return { ram: Math.round(100 * (1 - dispo / m.MemTotal)), memGo: Math.round(m.MemTotal / 1048576) };
}

const NOMS = { '/': 'Disque principal', '/mnt/films': 'Films', '/mnt/musique': 'Musique', '/mnt/sauvegarde': 'Sauvegarde' };

function nomDisque(point) {
  const partie = /^\/mnt\/films-(\d+)$/.exec(point);
  return partie ? 'Films, partie ' + partie[1] : NOMS[point] || 'Disque ' + point;
}

// Plusieurs disques réunis (mergerfs) : on montre l'espace réuni à la place de ses parties.
// S'il n'est pas monté, les parties restent dans la liste, pour que le problème se voie.
function regrouper(liste) {
  const reunis = liste.filter(d => d.type === 'fuse.mergerfs').map(d => d.point + '-');
  const rang = d => { const i = Object.keys(NOMS).indexOf(d.point); return i < 0 ? 99 : i; };
  return liste.filter(d => !reunis.some(r => d.point.startsWith(r) && /^\d+$/.test(d.point.slice(r.length))))
    .sort((a, b) => rang(a) - rang(b))
    .map(({ type, ...d }) => ({ ...d, nom: nomDisque(d.point) }));
}

function disques() {
  // Le disque principal (/) et les autres disques montés (/home, /mnt/…, /media/…), sans les systèmes virtuels
  const vus = {}, liste = [];
  (lire('/proc/mounts') || '').split('\n').forEach(x => {
    const [dev, point, type] = x.split(' ');
    const reuni = type === 'fuse.mergerfs';
    if (!dev || vus[dev] || (!reuni && (!dev.startsWith('/dev/') || /loop|ram/.test(dev))) || !/^(ext[234]|xfs|btrfs|vfat|exfat|ntfs3?|fuseblk|zfs|fuse\.mergerfs)$/.test(type)) return;
    if (point !== '/' && !/^\/(home|mnt|media|srv|data)/.test(point)) return;
    vus[dev] = true;
    try {
      const s = fs.statfsSync(point.replace(/\\040/g, ' '));
      const total = s.blocks * s.bsize, libre = s.bavail * s.bsize;
      if (total > 0) liste.push({ point, type, pct: Math.round(100 * (1 - libre / total)), libreGo: Math.round(libre / 1e9), totalGo: Math.round(total / 1e9) });
    } catch (e) {}
  });
  return regrouper(liste);
}

// Capteurs : hwmon (coretemp, k10temp, nct…, ventilateurs) puis les zones thermiques
function capteurs() {
  let temp = null, ventilo = 0, ventilos = 0, coeurs = [];
  const base = '/sys/class/hwmon';
  let dossiers = [];
  try { dossiers = fs.readdirSync(base); } catch (e) {}
  dossiers.forEach(h => {
    const d = path.join(base, h);
    const nom = lire(path.join(d, 'name')) || '';
    let fichiers = [];
    try { fichiers = fs.readdirSync(d); } catch (e) {}
    fichiers.forEach(f => {
      let m = f.match(/^temp(\d+)_input$/);
      if (m && /coretemp|k10temp|zenpower|cpu|nct|it87|w83|f71|asus|dell|hp/i.test(nom)) {
        const v = +lire(path.join(d, f)) / 1000;
        const etiquette = lire(path.join(d, 'temp' + m[1] + '_label')) || '';
        if (v > 5 && v < 125) {
          if (/core/i.test(etiquette)) coeurs.push(Math.round(v));
          if (temp === null || v > temp) temp = v;
        }
      }
      m = f.match(/^fan(\d+)_input$/);
      if (m) {
        const v = +lire(path.join(d, f));
        if (Number.isFinite(v)) { ventilos++; if (v > ventilo) ventilo = v; }
      }
    });
  });
  if (temp === null) {
    let zones = [];
    try { zones = fs.readdirSync('/sys/class/thermal').filter(z => /^thermal_zone\d+$/.test(z)); } catch (e) {}
    zones.forEach(z => { const v = +lire('/sys/class/thermal/' + z + '/temp') / 1000; if (v > 5 && v < 125 && (temp === null || v > temp)) temp = v; });
  }
  return { temp: temp === null ? undefined : Math.round(temp), coeurs, ventilos, ventilo: Math.round(ventilo) };
}

function reseau() {
  // Débit en direct de la carte réseau principale (celle de la route par défaut)
  let carte = null;
  (lire('/proc/net/route') || '').split('\n').slice(1).forEach(x => { const c = x.trim().split(/\s+/); if (c[1] === '00000000' && !carte) carte = c[0]; });
  if (!carte) return { enLigne: false };
  const rx = +lire('/sys/class/net/' + carte + '/statistics/rx_bytes'), tx = +lire('/sys/class/net/' + carte + '/statistics/tx_bytes');
  const t = Date.now(), avant = netAvant;
  netAvant = { rx, tx, t, carte };
  const ip = ((os.networkInterfaces()[carte] || []).filter(n => n.family === 'IPv4')[0] || {}).address || '';
  const vitesse = +lire('/sys/class/net/' + carte + '/speed');
  const r = { enLigne: lire('/sys/class/net/' + carte + '/operstate') !== 'down', carte, ip, lien: vitesse > 0 ? vitesse : undefined };
  if (avant && avant.carte === carte && t > avant.t) {
    const s = (t - avant.t) / 1000;
    r.recuKo = Math.max(0, Math.round((rx - avant.rx) / 1024 / s));
    r.envoyeKo = Math.max(0, Math.round((tx - avant.tx) / 1024 / s));
  }
  return r;
}

function mesurer() {
  const d = disques(), principal = d.filter(x => x.point === '/')[0] || d[0] || {};
  const c = capteurs();
  const charge = os.loadavg();
  dernier = Object.assign({ cpu: cpu(), coeursCpu: os.cpus().length, charge: Math.round(charge[0] * 100) / 100 }, memoire(),
    { disque: principal.pct, libreGo: principal.libreGo, disques: d, allume: Math.round(os.uptime()) }, c,
    { reseau: reseau(), t: Date.now() });
  if (!c.ventilos) dernier.ventilos = 0;
  return dernier;
}

if (ACTIF) { mesurer(); setInterval(mesurer, 3000).unref(); }

// Le serveur vu comme un appareil dans la section Appareils
function appareil() {
  if (!ACTIF || !dernier) return null;
  const h = os.hostname() || 'serveur';
  const sys = (lire('/etc/os-release') || '').match(/^PRETTY_NAME="?([^"\n]+)/m);
  return { id: 'serveur', type: 'serveur', nom: h.length <= 6 ? h.toUpperCase() : h, systeme: sys ? sys[1] : 'Linux',
    vu: dernier.t, connecte: true, bluetooth: true, ilYa: 0, raccourci: true, stats: dernier };
}

module.exports = { ACTIF, appareil, nomDisque, mesurer: () => dernier || (ACTIF ? mesurer() : null) };
