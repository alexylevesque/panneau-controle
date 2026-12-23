// Mémoire de Pablo : ce qu'on lui demande de retenir (« souviens-toi que mes clés sont dans le tiroir »).
// Gardée dans memoire.json, sur le serveur. Elle part à Gemini avec chaque demande, pour qu'il puisse répondre.
const fs = require('fs');
const path = require('path');

const FICHIER = path.join(__dirname, '..', '..', 'memoire.json');
const MAX = 100, LONGUEUR = 300;

let notes = [];                  // { id, texte, quand }
try { notes = JSON.parse(fs.readFileSync(FICHIER, 'utf8')); } catch (e) { /* rien de retenu encore */ }

function sauver() {
  fs.writeFileSync(FICHIER + '.tmp', JSON.stringify(notes));
  fs.renameSync(FICHIER + '.tmp', FICHIER);   // une panne de courant ne laisse pas un fichier à moitié écrit
}

function retenir(texte) {
  texte = String(texte || '').replace(/\s+/g, ' ').trim().slice(0, LONGUEUR);
  if (!texte) throw new Error('je n\'ai pas compris quoi retenir');
  if (notes.length >= MAX) throw new Error('ma mémoire est pleine, fais-moi oublier quelque chose');
  notes.push({ id: notes.reduce((m, x) => Math.max(m, x.id), 0) + 1, texte, quand: Date.now() });
  sauver();
}

function oublier(id) {
  const reste = notes.filter(x => x.id !== Number(id));
  if (reste.length === notes.length) throw new Error('je ne retrouve pas ce souvenir');
  notes = reste;
  sauver();
}

function toutOublier() { notes = []; sauver(); }

// Les actions offertes à l'IA
function actions() {
  const non = () => false;
  const liste = { 'memoire.retenir': { texte: 'retenir quelque chose pour plus tard ; valeur = le fait complet, ex. « Les clés d\'Alex sont dans le tiroir »', faire: retenir, danger: non } };
  if (notes.length) {
    liste['memoire.oublier'] = { texte: 'oublier un souvenir ; valeur = son numéro', faire: oublier, danger: non };
    liste['memoire.toutOublier'] = { texte: 'oublier tous les souvenirs', faire: toutOublier, danger: () => 'que j\'oublie tout ce que j\'ai retenu' };
  }
  return liste;
}

function texte() {
  if (!notes.length) return '(rien)';
  return notes.map(x => x.id + ' : ' + x.texte + ' (retenu le ' + new Date(x.quand).toLocaleString('fr-CA', { dateStyle: 'long', timeStyle: 'short' }) + ')').join('\n');
}

module.exports = { actions, texte, oublier, liste: () => notes };
