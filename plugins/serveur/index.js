// Serveur : l'ordi qui fait rouler le panneau (ex. la Z200 sous Ubuntu).
// Ses stats en direct s'affichent dans Appareils (voir stats.js). Ce plugin ajoute un Terminal protégé par un code.
// Le code est gardé haché dans serveur.json. Les commandes roulent avec l'utilisateur du service (pas root).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const commande = require('../../outils/commande');
const stats = require('./stats');

const ROOT = path.join(__dirname, '..', '..');
const FICHIER = path.join(ROOT, 'serveur.json');

module.exports = () => {
  if (!stats.ACTIF) return null;   // sur la tablette : rien à montrer

  let reg = { code: '', sel: '' };
  try { reg = Object.assign(reg, JSON.parse(fs.readFileSync(FICHIER, 'utf8'))); } catch (e) {}
  const sauver = () => { try { fs.writeFileSync(FICHIER, JSON.stringify(reg), { mode: 0o600 }); } catch (e) {} };
  const hacher = (code, sel) => crypto.scryptSync(String(code), sel, 32).toString('hex');

  let essais = 0, bloqueJusqua = 0;
  function verifier(code) {
    if (!reg.code) throw new Error('Choisis d\'abord un code');
    if (Date.now() < bloqueJusqua) throw new Error('Trop d\'essais. Réessaie dans quelques minutes.');
    const a = Buffer.from(hacher(code || '', reg.sel), 'hex'), b = Buffer.from(reg.code, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      if (++essais >= 5) { essais = 0; bloqueJusqua = Date.now() + 5 * 60000; }
      throw new Error('Mauvais code');
    }
    essais = 0;
  }

  let dossier = process.env.HOME || ROOT;
  const MARQUE = '__PANNEAU_PWD__';

  function executer(cmd) {
    return new Promise(resolve => {
      const t0 = Date.now();
      // On garde le dossier courant d'une commande à l'autre (pour que « cd » marche)
      const script = 'cd ' + JSON.stringify(dossier) + ' 2>/dev/null; ' + cmd + '\n__c=$?; echo; echo "' + MARQUE + '$(pwd)"; exit $__c';
      const p = spawn(commande('bash'), ['-c', script], { env: Object.assign({}, process.env, { TERM: 'dumb', COLUMNS: '100', LANG: process.env.LANG || 'C.UTF-8' }) });
      let sortie = '', coupe = false;
      const ajouter = c => { if (sortie.length < 200000) sortie += c; else coupe = true; };
      p.stdout.on('data', ajouter); p.stderr.on('data', ajouter);
      const minuterie = setTimeout(() => { p.kill('SIGKILL'); sortie += '\n(arrêté après 60 secondes)'; }, 60000);
      p.on('close', code => {
        clearTimeout(minuterie);
        const i = sortie.lastIndexOf(MARQUE);
        if (i > -1) { dossier = sortie.slice(i + MARQUE.length).trim() || dossier; sortie = sortie.slice(0, i).replace(/\n$/, ''); }
        resolve({ sortie: sortie.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') + (coupe ? '\n(sortie coupée)' : ''), code, dossier, ms: Date.now() - t0 });
      });
    });
  }

  return {
    name: 'Serveur',
    icon: '🗄️',
    actions: {
      code: { label: 'Choisir le code du terminal', run: async ({ nouveau, ancien }) => {
        nouveau = String(nouveau || '');
        if (!/^\d{4,8}$/.test(nouveau)) throw new Error('Le code doit avoir 4 à 8 chiffres');
        if (reg.code) verifier(ancien);
        reg.sel = crypto.randomBytes(16).toString('hex');
        reg.code = hacher(nouveau, reg.sel);
        sauver();
        return 'Code enregistré';
      } },
      terminal: { label: 'Terminal', run: async ({ code, cmd }) => {
        verifier(code);
        cmd = String(cmd || '').slice(0, 4000);
        if (!cmd.trim()) return { sortie: '', code: 0, dossier };
        return executer(cmd);
      } },
    },
    async status() {
      return { codeChoisi: !!reg.code, dossier, appareil: stats.appareil() };
    },
  };
};
