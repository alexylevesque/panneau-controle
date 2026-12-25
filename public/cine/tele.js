/* Le lecteur vidéo de la Fire TV, vu de la page. L'app de la télé (vega/cine) l'annonce avec cineTele({t:'pret'}).
   lecteurTele() rend un élément qui se comporte comme un <video> : le reste de Ciné n'a pas à savoir qui joue le film.
   La vidéo couvre la page, donc on envoie aussi à l'app ce qu'il faut écrire dessus. */
(() => {
  'use strict';
  const LIGNES = 13;   // ce qui rentre dans le menu de l'app
  let actuel = null, numero = 0;
  const envoyer = x => window.ReactNativeWebView.postMessage(JSON.stringify(x));

  window.cineTele = x => {
    if (x.t === 'pret') { window.cineTelePret = true; return; }
    if (actuel && x.numero === actuel.numero) actuel.recevoir(x);
  };

  window.lecteurTele = boite => {
    const noeud = document.createElement('div');
    const moi = ++numero;
    const etat = { p: 0, d: Number.NaN, h: 0, pause: false, saute: false, pret: 0, erreur: null, fini: false, src: '' };
    const dire = type => noeud.dispatchEvent(new Event(type));
    const lire = (nom, get, set) => Object.defineProperty(noeud, nom, { get, set: set || (() => { /* lecture seule */ }) });
    lire('duration', () => etat.d);
    lire('paused', () => etat.pause);
    lire('ended', () => etat.fini);
    lire('seeking', () => etat.saute);
    lire('readyState', () => etat.pret);
    lire('error', () => etat.erreur);
    lire('videoHeight', () => etat.h);
    lire('currentTime', () => etat.p, t => { etat.p = t; etat.saute = true; envoyer({ ordre: { aller: t } }); });
    lire('src', () => etat.src, url => {
      Object.assign(etat, { src: url, pret: 0, erreur: null, fini: false });
      envoyer({ film: { url: new URL(url, location.href).href, numero: moi } });
    });
    noeud.play = async () => { if (etat.pret) envoyer({ ordre: { jouer: true } }); };
    noeud.pause = () => envoyer({ ordre: { jouer: false } });
    noeud.load = () => { /* rien à libérer ici : arreter() s'en occupe */ };

    function recevoir(x) {
      if (x.d > 0) etat.d = x.d;
      if (x.h > 0) etat.h = x.h;
      etat.pause = x.pause;
      if (x.t === 'loadedmetadata') etat.pret = 1;
      else if (x.t === 'seeked') etat.saute = false;
      else if (x.t === 'ended') etat.fini = true;
      else if (x.t === 'error') etat.erreur = { code: x.code };
      else if (x.t === 'playing' || x.t === 'timeupdate') { etat.pret = 4; etat.pause = false; }
      if (!etat.saute && x.p > 0) etat.p = x.p;
      dire(x.t);
    }

    // Ce que la page montrerait par-dessus le film
    const ligne = n => ({ n: n.textContent, titre: n.tagName === 'H2', la: n.classList.contains('la'), ok: !!n.querySelector('svg') });
    function menu() {
      const m = boite.querySelector('.choix');
      if (!m) return null;
      const lignes = [...m.querySelectorAll('h2, .op')].map(ligne);
      const la = lignes.findIndex(l => l.la);
      const debut = Math.max(0, Math.min(la - (LIGNES >> 1), lignes.length - LIGNES));
      return lignes.slice(debut, debut + LIGNES);
    }
    let prevu = 0, avant = '';
    function montrer() {
      prevu = 0;
      const osd = boite.querySelector('.osd');
      if (!osd || actuel?.numero !== moi) return;
      const temps = osd.querySelectorAll('.temps span');
      const a = {
        on: osd.classList.contains('on'), titre: osd.querySelector('h1').textContent,
        part: Number.parseFloat(osd.querySelector('.barre em').style.left) / 100 || 0,
        t1: temps[0].textContent, t2: temps[1].textContent, attend: !boite.querySelector('.attend').hidden,
        boutons: [...osd.querySelectorAll('.bt')].filter(b => !b.hidden).map(b => ({ n: b.textContent.trim(), la: b.classList.contains('la') })),
        menu: menu(),
      };
      const texte = JSON.stringify(a);
      if (texte !== avant) { avant = texte; envoyer({ affichage: a }); }
    }
    const guetteur = new MutationObserver(() => { if (!prevu) prevu = setTimeout(montrer, 30); });
    guetteur.observe(boite, { subtree: true, childList: true, attributes: true, characterData: true });

    noeud.arreter = () => {
      if (actuel?.numero !== moi) return;
      guetteur.disconnect();
      clearTimeout(prevu);
      actuel = null;
      envoyer({ film: null });
    };
    actuel = { numero: moi, recevoir };
    return noeud;
  };
})();
