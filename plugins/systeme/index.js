// Système : mise à jour du panneau depuis GitHub, en un bouton.
const { execFile } = require('child_process');
const commande = require('../../outils/commande');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

// Déménagement : la tablette (migrer.js) envoie ses fichiers de données au nouveau serveur.
// Permis seulement avec le code écrit par serveur/installer.sh dans import-code.txt (effacé à la fin).
const CODE_IMPORT = path.join(ROOT, 'import-code.txt');
const DOSSIERS_IMPORT = ['public/contacts', 'public/pochettes', 'public/affiches', 'paroles'];
const PAS_IMPORTER = ['package.json', 'config.example.json', 'demenage.json', 'serveur.json', 'photos.json', 'version.json'];
let essaisImport = 0;
function verifierImport(code) {
  let bon = '';
  try { bon = fs.readFileSync(CODE_IMPORT, 'utf8').trim(); } catch (e) {}
  if (!bon) throw new Error('Pas de déménagement en cours sur ce serveur');
  if (String(code || '').trim() !== bon) {
    if (++essaisImport >= 10) { try { fs.unlinkSync(CODE_IMPORT); } catch (e) {} }
    throw new Error('Mauvais code de déménagement');
  }
}
function cheminImport(nom) {
  nom = String(nom || '');
  const parts = nom.split('/');
  const fichier = parts.pop();
  if (!fichier || fichier.charAt(0) === '.' || /[\\\0]/.test(fichier) || fichier.length > 200) return null;
  const dossier = parts.join('/');
  if (!dossier) return /^[\w.-]+\.(json|pem)$/.test(fichier) && PAS_IMPORTER.indexOf(fichier) === -1 ? path.join(ROOT, fichier) : null;
  return DOSSIERS_IMPORT.indexOf(dossier) > -1 ? path.join(ROOT, dossier, fichier) : null;
}

function git(args) {
  return new Promise((resolve, reject) => {
    execFile(commande('git'), args, { cwd: ROOT, timeout: 60000 }, (err, out, errOut) => {
      if (err) return reject(new Error((errOut || err.message).trim()));
      resolve(out.trim());
    });
  });
}

// Les derniers changements fusionnés : la première ligne de la description porte le titre
async function nouveautes() {
  try {
    const t = await git(['log', '-6', '--merges', '--date=format-local:%Y-%m-%d', '--format=%cd%x1f%b%x1e']);
    return t.split('\x1e').map(x => x.trim().split('\x1f')).filter(x => x[1]).map(x => ({ jour: x[0], titre: x[1].split('\n')[0].slice(0, 120) }));
  } catch (e) { return []; }
}

module.exports = () => ({
  name: 'Système',
  icon: '⚙️',
  actions: {
    update: {
      label: 'Mettre à jour',
      icon: '🔄',
      run: async () => {
        const before = await git(['rev-parse', 'HEAD']);
        await git(['pull', '--ff-only']);
        const after = await git(['rev-parse', 'HEAD']);
        if (before === after) return 'Déjà à jour ✔';
        // demarrer.sh relance le serveur automatiquement après cette sortie
        setTimeout(() => process.exit(0), 500);
        return { reload: true, message: 'Mis à jour! Redémarrage…' };
      },
    },
    importer: {
      label: 'Recevoir un fichier de la tablette',
      run: async ({ code, nom, b64 }) => {
        verifierImport(code);
        const dest = cheminImport(nom);
        if (!dest) throw new Error('Fichier refusé : ' + nom);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, Buffer.from(String(b64 || ''), 'base64'), /\.pem$/.test(dest) ? { mode: 0o600 } : undefined);
        return 'OK';
      },
    },
    importerFin: {
      label: 'Fin du déménagement',
      run: async ({ code }) => {
        verifierImport(code);
        try { fs.unlinkSync(CODE_IMPORT); } catch (e) {}
        // Le service (systemd) relance le panneau, qui relit toutes les données reçues
        setTimeout(() => process.exit(0), 500);
        return 'Déménagement terminé';
      },
    },
    reload: { label: 'Recharger', icon: '↻', run: async () => ({ reload: true, message: 'Rechargement…' }) },
  },
  async status() {
    // Après migrer.js : la page dans Fully Kiosk se rebranche sur le nouveau serveur
    let demenage = '';
    try { demenage = JSON.parse(fs.readFileSync(path.join(ROOT, 'demenage.json'), 'utf8')).adresse || ''; } catch (e) {}
    try {
      const d = await git(['log', '-1', '--format=%cd', '--date=format-local:%Y-%m-%d %H:%M']);
      return { texte: `Version du ${d}`, demenage, nouveautes: await nouveautes() };
    } catch (e) { return { texte: '', demenage }; }
  },
});
