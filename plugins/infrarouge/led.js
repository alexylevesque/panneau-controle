// Codes des petites télécommandes de bandes LED génériques (sans la télécommande d'origine).
// Trois modèles couvrent presque toutes ces bandes; tableaux tirés de WLED (wled00/ir_codes.h).
// Chaque bouton : [nom, code NEC, couleur]. Compatible Node 13.
const MODELES = {
  a: {
    nom: 'Modèle 1 (24 touches)',
    boutons: [
      ['Allumer', 0xF7C03F], ['Éteindre', 0xF740BF], ['Plus fort', 0xF700FF], ['Moins fort', 0xF7807F],
      ['Rouge', 0xF720DF, '#ff2a2a'], ['Vert', 0xF7A05F, '#22d04a'], ['Bleu', 0xF7609F, '#2a56ff'], ['Blanc', 0xF7E01F, '#ffffff'],
      ['Orange foncé', 0xF710EF, '#ff5a1f'], ['Vert pâle', 0xF7906F, '#5fe08a'], ['Bleu royal', 0xF750AF, '#4a6bff'], ['Orange', 0xF730CF, '#ff8c1f'],
      ['Ambre', 0xF708F7, '#ffb01f'], ['Jaune', 0xF728D7, '#ffe11f'], ['Turquoise', 0xF7B04F, '#1fd6c0'], ['Cyan', 0xF78877, '#1fc4ff'],
      ['Aqua', 0xF7A857, '#1f9dd6'], ['Mauve', 0xF7708F, '#8a3dff'], ['Magenta', 0xF748B7, '#d63dff'], ['Rose', 0xF76897, '#ff5fc4'],
      ['Flash', 0xF7D02F], ['Stroboscope', 0xF7F00F], ['Fondu', 0xF7C837], ['Doux', 0xF7E817],
    ],
  },
  b: {
    nom: 'Modèle 2 (24 touches)',
    boutons: [
      ['Allumer', 0xFFB04F], ['Éteindre', 0xFFF807], ['Plus fort', 0xFF906F], ['Moins fort', 0xFFB847],
      ['Rouge', 0xFF9867, '#ff2a2a'], ['Vert', 0xFFD827, '#22d04a'], ['Bleu', 0xFF8877, '#2a56ff'], ['Blanc', 0xFFA857, '#ffffff'],
      ['Orange foncé', 0xFFE817, '#ff5a1f'], ['Vert pâle', 0xFF48B7, '#5fe08a'], ['Bleu royal', 0xFF6897, '#4a6bff'], ['Orange', 0xFF02FD, '#ff8c1f'],
      ['Ambre', 0xFF50AF, '#ffb01f'], ['Jaune', 0xFF38C7, '#ffe11f'], ['Turquoise', 0xFF32CD, '#1fd6c0'], ['Cyan', 0xFF7887, '#1fc4ff'],
      ['Aqua', 0xFF28D7, '#1f9dd6'], ['Mauve', 0xFF20DF, '#8a3dff'], ['Magenta', 0xFF708F, '#d63dff'], ['Rose', 0xFFF00F, '#ff5fc4'],
      ['Flash', 0xFFB24D], ['Stroboscope', 0xFF00FF], ['Fondu', 0xFF58A7], ['Doux', 0xFF30CF],
    ],
  },
  c: {
    nom: 'Modèle 3 (44 touches)',
    boutons: [
      ['Marche / Arrêt', 0xFF02FD], ['Pause', 0xFF827D], ['Plus fort', 0xFF3AC5], ['Moins fort', 0xFFBA45],
      ['Rouge', 0xFF1AE5, '#ff2a2a'], ['Vert', 0xFF9A65, '#22d04a'], ['Bleu', 0xFFA25D, '#2a56ff'], ['Blanc', 0xFF22DD, '#ffffff'],
      ['Orange foncé', 0xFF2AD5, '#ff5a1f'], ['Vert pâle', 0xFFAA55, '#5fe08a'], ['Bleu royal', 0xFF926D, '#4a6bff'], ['Orange', 0xFF0AF5, '#ff8c1f'],
      ['Ambre', 0xFF38C7, '#ffb01f'], ['Jaune', 0xFF18E7, '#ffe11f'], ['Turquoise', 0xFF8A75, '#1fd6c0'], ['Cyan', 0xFFB847, '#1fc4ff'],
      ['Aqua', 0xFF9867, '#1f9dd6'], ['Mauve', 0xFFB24D, '#8a3dff'], ['Magenta', 0xFF7887, '#d63dff'], ['Rose', 0xFF58A7, '#ff5fc4'],
      ['Auto', 0xFFF00F], ['Plus vite', 0xFFE817], ['Plus lent', 0xFFC837],
    ],
  },
};

// Code NEC (24 bits, adresse 00 en tête) -> paquet infrarouge BroadLink (durées en unités de 32,84 µs)
function necVersBroadlink(code) {
  const durees = [9000, 4500];
  for (let i = 31; i >= 0; i--) durees.push(560, (code >>> i) & 1 ? 1690 : 560);
  durees.push(560, 40000);
  const octets = [];
  durees.forEach(us => {
    const n = Math.round(us / 32.84);
    if (n > 255) octets.push(0, n >> 8, n & 255); else octets.push(n);
  });
  return Buffer.from([0x26, 0, octets.length & 255, octets.length >> 8].concat(octets));
}

module.exports = { MODELES, necVersBroadlink };
