// Les réponses les plus courantes de Pablo : leur voix est fabriquée d'avance, donc elles sortent tout de suite.
// L'IA reçoit la même liste et les dit mot pour mot quand elles conviennent (plugins/voix/jarvis.js).
const BONNE_NUIT = 'Bonne nuit Alexy, dors bien!';
module.exports = [BONNE_NUIT, 'C\'est fait.', 'Salut! Ça va super bien.', 'La lumière est allumée.', 'La lumière est éteinte.', 'L\'alarme est arrêtée.', 'J\'ai changé le son.',
  'La barre de son est allumée.', 'La barre de son est éteinte.', 'La musique est en pause.', 'C\'est parti pour la musique.', 'De rien!'];
module.exports.BONNE_NUIT = BONNE_NUIT;
