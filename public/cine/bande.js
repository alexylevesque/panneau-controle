/* La bande-annonce joue dans le lecteur de YouTube, posé dans la page. On lui parle par messages, sans charger de script de YouTube
   dans le panneau. window.bandeAnnonce(boite, videos, dire) rend { touche, arreter } ; dire('joue' | 'fin' | 'rate'). */
(function () {
  'use strict';
  const YOUTUBE = 'https://www.youtube.com';
  const FINI = 0, JOUE = 1, CHARGE = 3;

  window.bandeAnnonce = function (boite, videos, dire) {
    let rang = -1, cadre = null, etat = -1, ici = 0, delai = 0, arrete = false;

    const envoyer = m => cadre?.contentWindow?.postMessage(JSON.stringify({ id: 1, channel: 'widget', ...m }), YOUTUBE);
    const ordre = (func, ...args) => envoyer({ event: 'command', func, args });

    function suivante() {
      clearTimeout(delai);
      cadre?.remove();
      cadre = null; etat = -1; ici = 0;
      rang++;
      if (rang >= videos.length) { finir('rate'); return; }
      const q = new URLSearchParams({ enablejsapi: 1, origin: location.origin, autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1, iv_load_policy: 3, hl: 'fr', cc_lang_pref: 'fr' });
      const c = document.createElement('iframe');
      c.className = 'bande'; c.title = 'Bande-annonce'; c.tabIndex = -1;
      c.allow = 'autoplay; encrypted-media';
      c.referrerPolicy = 'strict-origin-when-cross-origin';   // YouTube refuse de jouer sans savoir d'où on vient
      c.onload = () => envoyer({ event: 'listening' });
      c.src = YOUTUBE + '/embed/' + videos[rang].id + '?' + q;
      cadre = c;
      boite.prepend(c);
      delai = setTimeout(suivante, 15000);
    }

    function recevoir(ev) {
      if (ev.origin !== YOUTUBE || !cadre || ev.source !== cadre.contentWindow) return;
      let m;
      try { m = JSON.parse(ev.data); } catch (error) { console.warn(error); return; }
      if (m.event === 'onReady') {
        ordre('playVideo');
        clearTimeout(delai);
        delai = setTimeout(suivante, 45000);   // une pub peut passer avant
      }
      else if (m.event === 'onError') suivante();
      else if (m.event === 'onStateChange') changer(m.info);
      else if (m.event === 'infoDelivery' || m.event === 'initialDelivery') {
        if (typeof m.info?.currentTime === 'number') ici = m.info.currentTime;
        if (typeof m.info?.playerState === 'number') changer(m.info.playerState);
      }
    }
    function changer(nouveau) {
      if (nouveau === etat) return;
      etat = nouveau;
      if (etat === JOUE) { clearTimeout(delai); dire('joue', videos[rang]); }
      else if (etat === FINI) finir('fin');
    }

    // Les touches doivent rester à Ciné, même si le lecteur de YouTube prend la main
    const garde = setInterval(() => { if (document.activeElement === cadre) { cadre.blur(); window.focus(); } }, 300);

    function arreter() {
      arrete = true;
      clearTimeout(delai); clearInterval(garde);
      window.removeEventListener('message', recevoir);
      cadre?.remove();
      cadre = null;
    }
    function finir(raison) { if (!arrete) { arreter(); dire(raison); } }
    function sauter(n) { ici = Math.max(0, ici + n); ordre('seekTo', ici, true); }

    window.addEventListener('message', recevoir);
    suivante();
    return {
      arreter,
      touche(t) {
        if (t === 'ok' || t === 'lecture') ordre(etat === JOUE || etat === CHARGE ? 'pauseVideo' : 'playVideo');
        else if (t === 'gauche' || t === 'recule') sauter(-10);
        else if (t === 'droite' || t === 'avance') sauter(10);
      },
    };
  };
})();
