// Tablette : pile, chaleur, luminosité selon l'heure et écran noir la nuit.
// La pile et la chaleur sont lues dans /sys (Android, sans root), sinon avec termux-battery-status (Termux:API).
// Les réglages sont gardés dans tablette.json. La page applique la luminosité elle-même (Fully Kiosk ou voile noir).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const FICHIER = path.join(ROOT, 'tablette.json');

// Luminosité en % pour le jour, le soir (du coucher du soleil à 22 h) et la nuit (22 h au lever)
const DEFAUT = { auto: true, jour: 100, soir: 50, nuit: 15, noir: true, noirDe: 1, noirA: 6, alerte: 45,
  voix: true, mouvement: false, eteindre: false, v: 2 };  // Fully Kiosk Plus : voix, réveil par mouvement, vrai écran éteint la nuit
let reg = Object.assign({}, DEFAUT);
try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8')).reglages || {}); } catch (e) {}
// v2 : la détection de mouvement par caméra rendait la tablette instable (Android 6) : fermée par défaut
if ((reg.v || 1) < 2) { reg.mouvement = false; reg.v = 2; }
function sauver() { try { fs.writeFileSync(FICHIER, JSON.stringify({ reglages: reg })); } catch (e) {} }

function lire(f) { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return null; } }

// Pile : /sys/class/power_supply/battery (ou le premier dossier de type Battery)
function dossierPile() {
  const base = '/sys/class/power_supply';
  let noms = [];
  try { noms = fs.readdirSync(base); } catch (e) { return null; }
  const ordre = ['battery'].concat(noms.filter(n => n !== 'battery'));
  for (const n of ordre) {
    const d = path.join(base, n);
    if (lire(path.join(d, 'type')) === 'Battery' && lire(path.join(d, 'capacity')) !== null) return d;
  }
  return null;
}
let DOSSIER_PILE = dossierPile();

// Chaleur du processeur : la plus haute des zones thermiques qui donnent un chiffre plausible
function tempProcesseur() {
  let max = null, zones = [];
  try { zones = fs.readdirSync('/sys/class/thermal').filter(z => /^thermal_zone\d+$/.test(z)); } catch (e) { return null; }
  for (const z of zones) {
    const type = (lire('/sys/class/thermal/' + z + '/type') || '').toLowerCase();
    if (/batt|bms|pmic|charger|usb|ambient|skin|pa_therm|xo_therm/.test(type)) continue;
    let v = parseFloat(lire('/sys/class/thermal/' + z + '/temp'));
    if (!isFinite(v)) continue;
    if (v > 1000) v = v / 1000; else if (v > 150) v = v / 10;
    if (v >= 10 && v <= 120 && (max === null || v > max)) max = v;
  }
  return max === null ? null : Math.round(max);
}

let termuxApi = null; // null = pas encore essayé, false = pas installé
function viaTermux() {
  if (termuxApi === false) return Promise.resolve(null);
  return new Promise(resolve => {
    execFile('termux-battery-status', [], { timeout: 8000 }, (err, out) => {
      if (err) { termuxApi = false; return resolve(null); }
      try {
        const j = JSON.parse(out); termuxApi = true;
        resolve({ pile: Math.round(j.percentage), charge: j.status === 'CHARGING' || j.status === 'FULL', branchee: j.plugged !== 'UNPLUGGED',
          tempPile: typeof j.temperature === 'number' ? Math.round(j.temperature * 10) / 10 : null, sante: j.health || '' });
      } catch (e) { resolve(null); }
    });
  });
}

async function mesurer() {
  let m = null;
  if (!DOSSIER_PILE) DOSSIER_PILE = dossierPile();
  if (DOSSIER_PILE) {
    const st = lire(path.join(DOSSIER_PILE, 'status')) || '';
    const t = parseFloat(lire(path.join(DOSSIER_PILE, 'temp')));
    let branchee = null;
    ['ac', 'usb', 'wireless', 'AC', 'USB'].forEach(n => { const o = lire('/sys/class/power_supply/' + n + '/online'); if (o !== null) branchee = branchee || o === '1'; });
    m = { pile: parseInt(lire(path.join(DOSSIER_PILE, 'capacity')), 10), charge: st === 'Charging' || st === 'Full',
      branchee: branchee === null ? st !== 'Discharging' : branchee,
      tempPile: isFinite(t) ? Math.round(t) / 10 : null, sante: lire(path.join(DOSSIER_PILE, 'health')) || '', plein: st === 'Full' };
  }
  if (!m || m.tempPile === null) {
    const t = await viaTermux();
    if (t) m = Object.assign(t, m || {}, { tempPile: m && m.tempPile !== null ? m.tempPile : t.tempPile });
  }
  if (!m) return null;
  m.tempCpu = tempProcesseur();
  return m;
}

// Historique : une mesure aux 10 minutes, 24 h
let dernier = null, histo = [], depuisChaud = 0;
function niveau(m) {
  if (!m) return 'inconnu';
  const t = m.tempPile;
  if (t !== null && t >= reg.alerte + 5) return 'brulant';
  if (t !== null && t >= reg.alerte) return 'chaud';
  if (m.tempCpu !== null && m.tempCpu >= 85) return 'chaud';
  return 'ok';
}
async function tic() {
  const m = await mesurer();
  dernier = m;
  if (!m) return;
  const n = niveau(m);
  if (n !== 'ok' && !depuisChaud) { depuisChaud = Date.now(); console.log('[tablette] La tablette chauffe : pile ' + m.tempPile + ' °C'); }
  if (n === 'ok') depuisChaud = 0;
}
function noter() {
  if (dernier) histo.push({ t: Date.now(), p: dernier.pile, c: dernier.tempPile });
  if (histo.length > 144) histo = histo.slice(-144);
}
tic().then(noter);
setInterval(tic, 30 * 1000);
setInterval(noter, 10 * 60 * 1000);

function entier(v, min, max) { v = Math.round(+v); return isFinite(v) && v >= min && v <= max ? v : null; }

module.exports = () => ({
  name: 'Tablette',
  icon: '🔋',
  actions: {
    reglages: {
      label: "Réglages de l'écran",
      run: async (p) => {
        if (typeof p.auto === 'boolean') reg.auto = p.auto;
        ['noir', 'voix', 'mouvement', 'eteindre'].forEach(k => { if (typeof p[k] === 'boolean') reg[k] = p[k]; });
        ['jour', 'soir', 'nuit'].forEach(k => { const v = entier(p[k], 1, 100); if (v !== null) reg[k] = v; });
        const de = entier(p.noirDe, 0, 23), a = entier(p.noirA, 0, 23), al = entier(p.alerte, 35, 60);
        if (de !== null) reg.noirDe = de;
        if (a !== null) reg.noirA = a;
        if (al !== null) reg.alerte = al;
        sauver();
        return reg;
      },
    },
  },
  async status() {
    const m = dernier;
    return { reglages: reg, mesure: m, niveau: niveau(m), depuisChaud, histo,
      texte: !m ? 'État de la pile non disponible' : m.pile + ' %' + (m.tempPile !== null ? ' · ' + m.tempPile + ' °C' : '') };
  },
});
