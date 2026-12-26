// Ce que Pablo dit tout haut pour l'imprimante : impression finie, arrêtée ou en pause (avec la cause), filament qui va manquer.
// Le serveur parle directement au Google Home, même si aucune page n'est ouverte.
// S'il ne peut pas (débranché, musique en cours…), la phrase attend ici un petit moment et la page de la tablette la dit elle-même.
const ENCORE_UTILE = 30000;

// Codes d'erreur de Bambu (wiki.bambulab.com/en/hms/error-code) -> la cause, en mots simples.
// Pour l'AMS, le code commence par 07 (ou 12) et le numéro de fente : seule la fin compte.
const CAUSES = {
  '0300_8004': 'il n\'y a plus de filament', '0300_8015': 'il n\'y a plus de filament',
  '0300_8003': 'on dirait un spaghetti', '0C00_8002': 'on dirait un spaghetti',
  '0300_8002': 'la première couche est ratée', '0C00_8001': 'la première couche est ratée',
  '0300_8005': 'le capot de la tête est tombé',
  '0300_4006': 'la buse est bouchée', '0300_8016': 'la buse est bouchée',
  '0300_8008': 'la température de la buse a un problème', '0300_8009': 'la température du plateau a un problème',
  '0300_800A': 'du filament s\'accumule dans la chute', '0C00_8005': 'du filament s\'accumule dans la chute',
  '0300_800B': 'le couteau à filament est coincé',
  '0300_800F': 'la porte est ouverte', '0300_8042': 'la porte est ouverte',
  '0300_8014': 'la buse est couverte de filament ou le plateau est mal placé',
  '0300_8017': 'il y a quelque chose sur le plateau',
  '0300_8019': 'il n\'y a pas de plateau',
  '0300_4008': 'le changement de filament n\'a pas marché',
};
const CAUSES_AMS = {
  8003: 'le filament ne ressort pas de la tête', 8004: 'le filament ne revient pas dans la bobine',
  8005: 'le filament ne sort pas de la bobine', 8006: 'le filament ne rentre pas dans la tête',
  8007: 'le filament ne sort pas de la buse', 8010: 'une bobine est coincée ou emmêlée', 8011: 'il n\'y a plus de filament',
};
const ANNULEE = ['0300_400C', '0500_400E'];

function cause(code) {
  if (CAUSES[code]) return CAUSES[code];
  return /^(07|12)/.test(code) ? CAUSES_AMS[code.slice(5)] || '' : '';
}

// La phrase pour un changement d'état ; vide = rien à dire.
// voulu : la pause ou l'arrêt vient du panneau (ou de Pablo), la personne le sait déjà.
function phrase(etat, code, voulu) {
  if (etat === 'FINISH') return 'Ton impression 3D est finie.';
  const c = cause(code);
  if (voulu && !c) return '';
  if (etat === 'FAILED') {
    if (ANNULEE.includes(code)) return 'L\'impression 3D a été annulée.';
    return 'Attention, ton impression 3D s\'est arrêtée' + (c ? ' : ' + c : '') + '.';
  }
  return c ? 'Attention, il y a un problème avec ton impression 3D : ' + c + '. Elle est en pause.' : 'L\'imprimante 3D est en pause.';
}

let attente = null;
function annoncer(texte, memeLaNuit = false) {
  const { tablette, sortie } = global.panneauPlugins || {};
  if (!texte || (tablette && !tablette.peutParler(memeLaNuit))) return;   // voix fermée, ou la nuit
  const parLaTablette = () => { attente = { id: Date.now(), texte }; };
  if (!sortie) return parLaTablette();
  sortie.actions.dire.run({ texte }).catch(parLaTablette);
}
const enAttente = () => (attente && Date.now() - attente.id < ENCORE_UTILE ? attente : null);

module.exports = { phrase, annoncer, enAttente };
