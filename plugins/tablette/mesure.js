// Mesure de la pile et de la chaleur de la tablette (Android, sans root), sinon avec termux-battery-status.
// Utilisé par le plugin Tablette quand le panneau roule sur la tablette (Termux).
// Gardé compatible avec Node 13 (Termux sur Android 6).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const commande = require('../../outils/commande');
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
    let v = Number.parseFloat(lire('/sys/class/thermal/' + z + '/temp'));
    if (!Number.isFinite(v)) continue;
    if (v > 1000) v = v / 1000; else if (v > 150) v = v / 10;
    if (v >= 10 && v <= 120 && (max === null || v > max)) max = v;
  }
  return max === null ? null : Math.round(max);
}

let termuxApi = null; // null = pas encore essayé, false = pas installé
function viaTermux() {
  if (termuxApi === false) return Promise.resolve(null);
  return new Promise(resolve => {
    execFile(commande('termux-battery-status'), [], { timeout: 8000 }, (err, out) => {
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
    const t = Number.parseFloat(lire(path.join(DOSSIER_PILE, 'temp')));
    let branchee = null;
    ['ac', 'usb', 'wireless', 'AC', 'USB'].forEach(n => { const o = lire('/sys/class/power_supply/' + n + '/online'); if (o !== null) branchee = branchee || o === '1'; });
    m = { pile: Number.parseInt(lire(path.join(DOSSIER_PILE, 'capacity')), 10), charge: st === 'Charging' || st === 'Full',
      branchee: branchee === null ? st !== 'Discharging' : branchee,
      tempPile: Number.isFinite(t) ? Math.round(t) / 10 : null, sante: lire(path.join(DOSSIER_PILE, 'health')) || '', plein: st === 'Full' };
  }
  if (!m || m.tempPile === null) {
    const t = await viaTermux();
    if (t) m = Object.assign(t, m || {}, { tempPile: m && m.tempPile !== null ? m.tempPile : t.tempPile });
  }
  if (!m) return null;
  m.tempCpu = tempProcesseur();
  return m;
}

module.exports = mesurer;
