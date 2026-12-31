/* Chercher dans les films de la tour. « spiderman », « Spider-Man » et « spider man » sont pareils, et une ou deux fautes passent.
   window.chercherFilms(films, texte) rend les films trouvés, les plus proches en premier. */
(function () {
  'use strict';
  const coller = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const mots = s => String(s || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

  // Le moins de fautes entre « voulu » et un bout de « titre »
  function fautes(voulu, titre) {
    let avant = new Array(titre.length + 1).fill(0);
    for (let i = 1; i <= voulu.length; i++) {
      const ici = [i];
      for (let j = 1; j <= titre.length; j++) ici[j] = Math.min(avant[j] + 1, ici[j - 1] + 1, avant[j - 1] + (voulu[i - 1] === titre[j - 1] ? 0 : 1));
      avant = ici;
    }
    return Math.min(...avant);
  }
  function permises(longueur) {
    if (longueur < 4) return 0;
    return longueur < 8 ? 1 : 2;
  }
  // 0 : rien à voir. Plus c'est haut, plus c'est proche.
  function note(voulu, titre) {
    const colle = coller(titre);
    if (!colle) return 0;
    if (colle === voulu) return 10;
    if (colle.startsWith(voulu)) return 8;
    // Le début d'un mot : « express » dans « Le Pôle express »
    const m = mots(titre);
    if (m.some((_, i) => coller(m.slice(i).join('')).startsWith(voulu))) return 6;
    if (voulu.length > 2 && colle.includes(voulu)) return 4;
    const n = fautes(voulu, colle);
    return n <= permises(voulu.length) ? 3 - n : 0;
  }

  window.chercherFilms = function (films, texte) {
    const voulu = coller(texte);
    if (!voulu) return [];
    return films
      .map(f => ({ f, n: Math.max(note(voulu, f.titre), note(voulu, f.original) - 0.5, note(voulu, f.dossier) - 0.5) }))
      .filter(x => x.n > 0)
      .sort((a, b) => b.n - a.n || a.f.titre.localeCompare(b.f.titre, 'fr'))
      .map(x => x.f);
  };
})();
