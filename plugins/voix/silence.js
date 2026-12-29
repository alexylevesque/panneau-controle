// Dit si la pièce est silencieuse, pour que l'écouteur se repose : reconnaître « Hey Pablo » sans arrêt prenait
// près du tiers d'un cœur de la Z200, jour et nuit.
// Le silence n'est pas zéro (frigo, ventilateur, souffle du micro) : on suit le bruit de fond, le plus bas des
// 5 à 10 dernières secondes. Tout ce qui dépasse un peu réveille l'écouteur, même une voix faible au fond de la pièce.
const DEPASSE = 1.5;                     // volume par rapport au fond (environ 3,5 dB)
const FENETRE = 63;                      // blocs de 80 ms : 5 s
const SUITE = 19;                        // blocs calculés après le dernier bruit (1,5 s) : la fin du mot, et les pauses

// Le micro de la tablette bouge d'environ 5 dB même au calme : l'écouteur vérifie donc aussi si c'est une voix (ecouteur.js).

class Silence {
  constructor() {
    this.avant = Infinity;               // le plus bas de la fenêtre précédente
    this.fond = Infinity;                // et de celle en cours
    this.blocs = 0;
    this.reste = SUITE;                  // au départ, on ne connaît pas encore le fond
  }

  // volume d'un bloc, avant l'amplification -> vrai si on peut se reposer
  ajouter(volume) {
    if (++this.blocs > FENETRE) { this.avant = this.fond; this.fond = Infinity; this.blocs = 1; }
    this.fond = Math.min(this.fond, Math.max(1, volume));
    if (volume > Math.min(this.avant, this.fond) * DEPASSE) this.reste = SUITE;
    else if (this.reste > 0) this.reste--;
    return this.reste === 0;
  }
}

module.exports = Silence;
