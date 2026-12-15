// Trouve le chemin complet d'un programme (ffmpeg, git, bash…) dans des dossiers système fixes,
// au lieu de se fier au PATH, qui peut contenir des dossiers modifiables par n'importe qui.
const fs = require('fs');
const path = require('path');

const DOSSIERS = [
  '/usr/local/bin', '/usr/bin', '/bin', '/usr/local/sbin', '/usr/sbin', '/sbin',
  '/opt/homebrew/bin',                    // Mac (Homebrew)
  '/data/data/com.termux/files/usr/bin',  // tablette (Termux)
];
const trouves = {};

function commande(nom) {
  if (trouves[nom]) return trouves[nom];
  for (const d of DOSSIERS) {
    const p = path.join(d, nom);
    try { fs.accessSync(p, fs.constants.X_OK); trouves[nom] = p; return p; } catch (e) { /* pas dans ce dossier */ }
  }
  // Pas trouvé : on renvoie un chemin complet quand même, l'appel échouera proprement (ENOENT) comme avant
  return path.join('/usr/bin', nom);
}

module.exports = commande;
