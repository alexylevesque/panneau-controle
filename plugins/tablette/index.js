// Tablette : pile, chaleur, luminosité selon l'heure et écran noir la nuit.
// La pile et la chaleur sont lues dans /sys (Android, sans root), sinon avec termux-battery-status (Termux:API).
// Les réglages sont gardés dans tablette.json. La page applique la luminosité elle-même (Fully Kiosk ou voile noir).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const FICHIER = path.join(ROOT, 'tablette.json');

// Luminosité en % pour le jour, le soir (du coucher du soleil à 22 h) et la nuit (22 h au lever)
const DEFAUT = { auto: true, jour: 100, soir: 50, nuit: 15, noir: true, noirDe: 21, noirA: 6, alerte: 45,
  voix: true, mouvement: false, eteindre: false, v: 3 };  // Fully Kiosk Plus : voix, réveil par mouvement, vrai écran éteint la nuit
let reg = Object.assign({}, DEFAUT);
try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8')).reglages || {}); } catch (e) {}
// v2 : la détection de mouvement par caméra rendait la tablette instable (Android 6) : fermée par défaut
if ((reg.v || 1) < 2) { reg.mouvement = false; reg.v = 2; }
// v3 : écran noir dès 21 h (avant : 1 h)
if (reg.v < 3) { reg.noir = true; reg.noirDe = 21; reg.v = 3; sauver(); }
function sauver() { try { fs.writeFileSync(FICHIER, JSON.stringify({ reglages: reg })); } catch (e) {} }

const mesurerIci = require('./mesure');

// Quand le serveur roule sur un autre ordi (ex. la Z200), la page dans Fully Kiosk envoie la pile de la tablette ici.
let recue = null, recueLe = 0;
async function mesurer() {
  if (recue && Date.now() - recueLe < 2 * 60 * 1000) return recue;
  return mesurerIci();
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
tic().then(noter, () => {});
setInterval(tic, 30 * 1000);
setInterval(noter, 10 * 60 * 1000);

function entier(v, min, max) { v = Math.round(+v); return Number.isFinite(v) && v >= min && v <= max ? v : null; }

// Le panneau a-t-il le droit de parler tout seul ? Pas si la voix est fermée, ni la nuit (mêmes heures que l'écran noir)
// memeLaNuit : pour ce qu'on veut entendre à toute heure (les DVD)
function peutParler(memeLaNuit = false) {
  const h = new Date().getHours(), de = reg.noirDe, a = reg.noirA;
  const nuit = de < a ? h >= de && h < a : de !== a && (h >= de || h < a);
  return reg.voix && (memeLaNuit || !nuit);
}

module.exports = () => ({
  peutParler,
  name: 'Tablette',
  icon: '🔋',
  actions: {
    mesure: {
      label: 'Mesure envoyée par la tablette',
      run: async (p) => {
        const m = p && p.mesure;
        if (!m || typeof m !== 'object' || !Number.isFinite(+m.pile)) return false;
        const n = v => (v === null || v === undefined || !Number.isFinite(+v) ? null : +v);
        recue = { pile: Math.round(+m.pile), charge: !!m.charge, branchee: !!m.branchee, tempPile: n(m.tempPile),
          sante: String(m.sante || '').slice(0, 30), plein: !!m.plein, tempCpu: n(m.tempCpu) };
        recueLe = Date.now();
        await tic();
        return true;
      },
    },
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
