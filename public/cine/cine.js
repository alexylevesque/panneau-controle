// Ciné : notre app de films pour la télé, contrôlée avec la télécommande.
// Les films et la lecture passent par le plugin « cine » du panneau (plugins/cine). Marche aussi au clavier et à la souris sur le Mac.
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const ecran = $('#ecran'), boite = $('#lecteur');
  const lireLocal = c => { try { return localStorage.getItem(c) || ''; } catch (e) { return ''; } };
  const ecrireLocal = (c, v) => { try { localStorage.setItem(c, v); } catch (e) { /* pas grave : le choix ne sera pas retenu */ } };
  const jeton = new URLSearchParams(location.search).get('token') || lireLocal('token');

  // Les polices du panneau
  for (const [nom, fichier, weight] of [['Inter', 'inter-400', '400'], ['Inter', 'inter-500', '500'], ['Inter', 'inter-600', '600'], ['Instrument Serif', 'instrument-serif-400', '400']]) {
    document.fonts.add(new FontFace(nom, 'url(/polices/' + fichier + '.woff2) format("woff2")', { weight }));
  }

  const DESSINS = {
    joue: '<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.500 3.640A1 1 0 0 0 7 4.500z"/>',
    pause: '<rect x="5" y="4" width="5" height="16" rx="1.500"/><rect x="14" y="4" width="5" height="16" rx="1.500"/>',
    debut: '<path d="M12 4a8 8 0 1 1-7.750 6h2.600A5.500 5.500 0 1 0 12 6.500V10L6.500 5.250 12 .500z"/>',
    coche: '<path d="M9.500 18.500 3 12l2-2 4.500 4.500L19 5l2 2z"/>',
    langue: '<path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm2 5v2h12V9zm0 4v2h8v-2z"/>',
    crayon: '<path d="M3 17.200V21h3.800L18 9.800 14.200 6zM20.700 7.100a1 1 0 0 0 0-1.400l-2.400-2.400a1 1 0 0 0-1.400 0L15.100 5.100l3.800 3.800z"/>',
    bande: '<path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm6 4v8l6-4z" fill-rule="evenodd"/>',
    loupe: '<path d="M10 3a7 7 0 1 0 4.200 12.600l5.100 5.100 1.400-1.400-5.100-5.100A7 7 0 0 0 10 3zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10z"/>',
    poubelle: '<path d="M9 3h6l1 2h4v2H4V5h4zM6 8.500h12L17 21H7z"/>',
    disque: '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 7a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM5 12a7 7 0 0 1 7-7v2a5 5 0 0 0-5 5z" fill-rule="evenodd"/>',
  };
  const dessin = n => '<svg viewBox="0 0 24 24" aria-hidden="true">' + DESSINS[n] + '</svg>';

  // Petit constructeur : e('div', 'classe', enfant ou texte…). Le texte n'est jamais lu comme du HTML.
  function e(nom, classe, ...enfants) {
    const x = document.createElement(nom);
    if (classe) x.className = classe;
    x.append(...enfants.filter(c => c !== null && c !== undefined && c !== ''));
    return x;
  }
  function icone(nom) { const x = document.createElement('template'); x.innerHTML = dessin(nom); return x.content.firstChild; }

  async function api(action, corps, garder) {
    const r = await fetch('/api/cine/action/' + action, {
      method: 'POST', keepalive: !!garder,
      headers: { 'Content-Type': 'application/json', ...(jeton ? { 'x-token': jeton } : {}) },
      body: JSON.stringify(corps || {}),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || 'Erreur ' + r.status);
    return j.result;
  }
  const avecJeton = u => {
    if (!jeton) return u;
    return u + (u.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(jeton);
  };
  const image = (f, type, largeur) => avecJeton('/f/cine/image/' + f.id + '/' + type + '?l=' + largeur + '&tag=' + encodeURIComponent({ Primary: f.affiche, Logo: f.logo }[type] || f.fond));
  const fin = window.devicePixelRatio || 1;   // une télé 4K a plus de points

  let minuterieAvis = 0;
  function avis(texte) {
    const a = $('#avis');
    a.textContent = texte; a.classList.add('on');
    clearTimeout(minuterieAvis);
    minuterieAvis = setTimeout(() => a.classList.remove('on'), 3000);
  }

  const deuxChiffres = n => String(n).padStart(2, '0');
  function horloge(s) {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return (h ? h + ':' + deuxChiffres(m) : m) + ':' + deuxChiffres(s % 60);
  }
  function duree(s) {
    const m = Math.max(1, Math.round(s / 60));
    if (m < 60) return m + ' min';
    return Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + deuxChiffres(m % 60) : '');
  }
  // Les dernières minutes sont le générique : le film est fini
  const enCours = f => f.position > 30 && !(f.duree && f.position > f.duree - Math.max(60, 0.04 * f.duree));

  // ---- L'image du fond ----
  let fondVoulu = '';
  function montrerFond(f) {
    let src = '';
    if (f?.fond) src = image(f, 'Backdrop', Math.round(1920 * fin));
    else if (f?.affiche) src = image(f, 'Primary', Math.round(1280 * fin));
    if (src === fondVoulu) return;
    fondVoulu = src;
    const [a, b] = document.querySelectorAll('#fond img');
    const avant = a.classList.contains('on') ? a : b, apres = avant === a ? b : a;
    if (!src) { avant.classList.remove('on'); return; }
    apres.onload = () => { if (fondVoulu === src) { apres.classList.add('on'); avant.classList.remove('on'); } };
    apres.onerror = () => avant.classList.remove('on');
    apres.src = src;
  }

  function meta(f) {
    const m = e('div', 'meta');
    if (f.annee) m.append(e('span', '', String(f.annee)));
    if (f.duree) m.append(e('span', '', duree(f.duree)));
    if (f.genres.length) m.append(e('span', '', f.genres.slice(0, 3).join(', ')));
    if (f.classement) m.append(e('b', '', f.classement));
    if (f.version) m.append(e('span', '', 'Version : ' + f.version.toLowerCase()));
    return m;
  }

  // ---- Les vues : chacune répond aux touches ----
  let vue = { touche() {} };
  let liste = { films: [], dvd: '' };

  // ---- Bande-annonce à l'accueil : elle part quand on reste sur un film, puis prend tout l'écran ----
  const AVANT_BANDE = 2000, AVANT_PLEIN = 10000;
  const apercu = (() => {
    const place = $('#apercu');
    let lecture = null, minuterie = 0, mPlein = 0, tour = 0;
    function arreter() {
      tour++;
      clearTimeout(minuterie); clearTimeout(mPlein);
      lecture?.arreter();
      lecture = null;
      place.classList.remove('on');
      document.body.classList.remove('plein');
    }
    async function partir(f, moi) {
      let videos = [];
      try { videos = await api('bande', { id: f.id }); } catch (error) { console.warn(error); }   // l'accueil marche sans
      if (moi !== tour || !videos.length) return;
      lecture = window.bandeAnnonce(place, videos, quoi => {
        if (quoi === 'fin' || quoi === 'rate') { arreter(); return; }
        if (quoi !== 'joue' || place.classList.contains('on')) return;
        place.classList.add('on');
        mPlein = setTimeout(() => document.body.classList.add('plein'), AVANT_PLEIN);
      });
    }
    return {
      arreter,
      attendre(f) {
        arreter();
        if (!f.tmdb) return;
        const moi = tour;
        minuterie = setTimeout(() => partir(f, moi), AVANT_BANDE);
      },
      touche(t) { lecture?.touche(t); },
      get joue() { return lecture !== null; },
      get plein() { return document.body.classList.contains('plein'); },
    };
  })();

  // ---- Accueil ----
  const PAR_LIGNE = 7;
  const place = { film: '', rangee: '' };   // pour revenir au même endroit après un film
  function rangeesDe(films) {
    const r = [];
    const suite = films.filter(enCours).sort((a, b) => b.quand.localeCompare(a.quand));
    if (suite.length) r.push({ cle: 'suite', titre: 'Continuer', films: suite, large: true });
    if (films.length > 2 * PAR_LIGNE) {
      r.push({ cle: 'neuf', titre: 'Ajoutés récemment', films: films.slice().sort((a, b) => b.ajoute.localeCompare(a.ajoute)).slice(0, 12) });
    }
    for (let i = 0; i < films.length; i += PAR_LIGNE) {
      r.push({ cle: 'tous' + i, titre: i ? '' : 'Mes films', films: films.slice(i, i + PAR_LIGNE) });
    }
    return r;
  }

  // Deux couleurs tirées du titre, pour les films sans affiche
  function teintes(titre) {
    let n = 0;
    for (const c of titre) n = (n * 31 + c.codePointAt(0)) % 9973;
    const t = [[18, 44], [345, 38], [285, 30], [215, 34], [160, 26], [35, 42]][n % 6];
    return ['hsl(' + t[0] + ' ' + t[1] + '% 42%)', 'hsl(' + (t[0] - 18) + ' ' + t[1] + '% 17%)'];
  }

  // Où on est rendu dans le film, ou le crochet s'il est vu
  function marques(f, img) {
    if (enCours(f) && f.duree) {
      const av = e('div', 'av', e('i'));
      av.firstChild.style.width = Math.round(100 * f.position / f.duree) + '%';
      img.append(av);
    } else if (f.vu) { const v = e('div', 'coche'); v.append(icone('coche')); img.append(v); }
  }

  function carte(f, large) {
    const c = e('button', 'carte' + (large ? ' large' : ''));
    const img = e('div', 'img');
    const sans = () => {
      const s = e('div', 'sans', f.titre), t = teintes(f.titre);
      s.style.setProperty('--t1', t[0]); s.style.setProperty('--t2', t[1]);
      img.prepend(s);
    };
    const type = large && f.fond ? 'Backdrop' : 'Primary';
    if (type === 'Backdrop' || f.affiche) {
      const i = new Image();
      i.alt = f.titre; i.loading = 'lazy';
      i.onerror = () => { i.remove(); sans(); };
      i.src = image(f, type, Math.round((large || f.capture ? 640 : 342) * fin));
      img.append(i);
      if (f.capture && !large) img.append(e('div', 'sans', f.titre));   // une image du film n'a pas le titre écrit dessus
    } else sans();
    marques(f, img);
    c.append(img);
    if (large) {
      c.append(e('div', 'nom', f.titre), e('div', 'nom reste', 'Il reste ' + duree(f.duree - f.position)));
      c.lastChild.style.marginTop = '0';
    } else if (f.version) img.append(e('div', 'version', f.version));
    return c;
  }

  function vueAccueil() {
    const rangees = rangeesDe(liste.films);
    const info = e('div', 'info'), corps = e('div', 'rangees'), heure = e('div', 'heure');
    const tete = e('div', 'tete', e('div', 'marque', 'Ciné'), e('div', 'numero', liste.versionCine || ''));
    const barre = e('button', 'chercher', icone('loupe'), e('span', '', 'Chercher un film'));
    barre.onclick = () => vueRecherche('');
    tete.append(barre);
    if (liste.dvd) { const d = e('div', 'dvd', e('span', '', liste.dvd)); d.prepend(icone('disque')); tete.append(d); }
    tete.append(heure);
    ecran.replaceChildren(tete, info, e('div', 'voir', corps));
    const dire = () => { const d = new Date(); heure.textContent = d.getHours() + ':' + deuxChiffres(d.getMinutes()); };
    dire();
    const tic = setInterval(dire, 5000);
    // Un film prêt ou une affiche trouvée apparaît tout seul
    const apparence = l => JSON.stringify([l.versionCine, l.dvd, l.films.map(f => [f.id, f.titre, f.affiche, f.fond, f.logo, f.resume, f.version])]);
    const neuf = setInterval(async () => {
      if (apercu.joue) return;
      try {
        const l = await api('films');
        if (vue !== moiVue || apercu.joue) return;
        // Le panneau a été mis à jour : on prend la nouvelle version sans fermer l'app
        if (liste.versionCine && l.versionCine && l.versionCine !== liste.versionCine) { location.reload(); return; }
        if (apparence(l) === apparence(liste)) return;
        liste = l;
        if (liste.films.length) vueAccueil();
      } catch (error) { console.warn(error); }
    }, 30000);

    let r = 0, minuterie = 0, quitter = 0, trouve = false, enHaut = false;
    rangees.forEach((x, i) => {
      x.c = 0;
      x.piste = e('div', 'piste');
      x.noeuds = x.films.map((f, j) => {
        const c = carte(f, x.large);
        c.onclick = () => { r = i; x.c = j; viser(); ouvrir(); };
        x.piste.append(c);
        return c;
      });
      x.noeud = e('section', 'rangee', x.titre ? e('h2', '', x.titre) : null, x.piste);
      corps.append(x.noeud);
      const j = x.films.findIndex(f => f.id === place.film);
      if (j >= 0 && (x.cle === place.rangee || place.rangee === 'suite' && !trouve)) { r = i; x.c = j; trouve = true; }
    });

    const choisi = () => rangees[r].films[rangees[r].c];
    function decrire() {
      const f = choisi();
      info.className = 'info' + (f.titre.length > 32 ? ' long' : '');
      info.replaceChildren(e('h1', '', f.titre), meta(f), f.resume ? e('p', '', f.resume) : '');
      montrerFond(f);
    }
    function viser() {
      const x = rangees[r];
      enHaut = false; barre.classList.remove('la');
      for (const n of corps.querySelectorAll('.la')) n.classList.remove('la');
      x.noeuds[x.c].classList.add('la');
      rangees.forEach((y, i) => y.noeud.classList.toggle('passee', i < r));
      corps.style.transform = 'translateY(' + (rangees[0].noeud.offsetTop - x.noeud.offsetTop) + 'px)';
      // La piste glisse seulement quand la carte choisie sortirait de l'écran
      const n = x.noeuds[x.c], bord = x.noeuds[0].offsetLeft, max = Math.max(0, x.piste.scrollWidth - corps.clientWidth);
      const trop = n.offsetLeft + n.offsetWidth + bord - corps.clientWidth;
      x.piste.style.transform = 'translateX(' + -Math.min(max, Math.max(0, trop)) + 'px)';
      place.film = choisi().id; place.rangee = x.cle;
      apercu.attendre(choisi());
      // On attend que la personne s'arrête avant de changer la grande image
      clearTimeout(minuterie);
      minuterie = setTimeout(decrire, 180);
    }
    const ouvrir = () => vueFiche(choisi());

    function glisser(d) {
      const x = rangees[r];
      if (!x.films[x.c + d]) return;
      x.c += d; viser();
    }
    function descendre(d) {
      const x = rangees[r], y = rangees[r + d];
      if (!y) return;
      // Dans la grille, on reste dans la même colonne
      if (x.cle.startsWith('tous') && y.cle.startsWith('tous')) y.c = Math.min(x.c, y.films.length - 1);
      r += d; viser();
    }
    // Au-dessus de la première rangée : la barre de recherche
    function monter() {
      if (r > 0) { descendre(-1); return; }
      apercu.arreter();
      enHaut = true;
      for (const n of corps.querySelectorAll('.la')) n.classList.remove('la');
      barre.classList.add('la');
    }
    function partir() {
      if (Date.now() - quitter < 3000) return fermerApp();
      quitter = Date.now();
      avis('Appuie encore sur Retour pour quitter');
    }
    const touches = {
      gauche: () => glisser(-1), droite: () => glisser(1), haut: monter, bas: () => descendre(1),
      ok: ouvrir, retour: partir, lecture: () => jouer(choisi(), enCours(choisi()) ? choisi().position : 0),
    };

    const touchesHaut = { bas: viser, ok: () => vueRecherche(''), retour: viser };

    const moiVue = {
      touche(t) {
        if (enHaut) { touchesHaut[t]?.(); return; }
        if (apercu.plein && t === 'lecture') { apercu.touche(t); return; }
        // Pendant la bande-annonce, Retour l'arrête. En plein écran, les flèches aussi, sans changer de film.
        if (apercu.joue && (t === 'retour' || apercu.plein && t !== 'ok')) { apercu.arreter(); return; }
        touches[t]?.();
      },
      cachee: apercu.arreter,
      commencer: vueRecherche,   // une lettre du clavier du Mac part la recherche
      fin() { apercu.arreter(); clearInterval(tic); clearInterval(neuf); clearTimeout(minuterie); },
    };
    changer(moiVue);
    viser(); decrire();
  }

  // Dans l'app de la télé, c'est elle qui se ferme ; dans un navigateur, il n'y a rien à fermer
  function fermerApp() { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage('fermer'); }

  function changer(v) { vue.fin?.(); vue = v; }

  // Une rangée de boutons ou une liste, avec un seul choisi à la fois
  function boutons(noeuds, depart = 0) {
    let i = depart;
    const viser = n => { noeuds[i].classList.remove('la'); i = n; noeuds[i].classList.add('la'); };
    viser(i);
    return { bouger(d) { if (noeuds[i + d]) viser(i + d); }, ok() { noeuds[i].onclick(); }, tous: noeuds, viser, get ici() { return i; } };
  }
  function bouton(texte, nomIcone, action) {
    const b = e('button', 'bt', e('span', '', texte));
    if (nomIcone) b.prepend(icone(nomIcone));
    b.onclick = action;
    return b;
  }

  // ---- Fiche d'un film ----
  function finVers(secondes) {
    const d = new Date(Date.now() + secondes * 1000);
    return d.getHours() + ' h ' + deuxChiffres(d.getMinutes());
  }
  // Le titre dessiné du film, comme sur l'affiche ; sinon le titre écrit
  function enseigne(f) {
    const h = e('h1', '', f.titre);
    if (!f.logo) return h;
    const i = new Image();
    i.className = 'logo'; i.alt = f.titre;
    i.onerror = () => i.replaceWith(h);
    i.src = image(f, 'Logo', 1000);
    return i;
  }
  function acteur(a) {
    const rond = e('div', 'rond', initiales(a.nom));
    if (a.photo) {
      const i = new Image();
      i.alt = ''; i.onload = () => rond.replaceChildren(i);
      i.src = image({ id: a.id, affiche: a.photo }, 'Primary', 260);
    }
    return e('div', 'acteur', rond, e('div', 'qui', a.nom), e('div', 'role', a.role));
  }
  const initiales = nom => nom.split(' ').map(m => m[0] || '').slice(0, 2).join('');

  // « surBouton » : le bouton choisi en arrivant
  function vueFiche(f, surBouton) {
    montrerFond(f);
    const par = e('div', 'par'), distribution = e('div', 'distribution');
    const barre = e('div', 'barre', e('i'));
    barre.hidden = !enCours(f);
    if (f.duree) barre.firstChild.style.transform = 'scaleX(' + f.position / f.duree + ')';
    const bVu = bouton(f.vu ? 'Vu' : 'Marquer comme vu', 'coche', async () => {
      const vu = !f.vu;
      try {
        await api('vu', { id: f.id, vu });
      } catch (error) {
        avis(error.message);
        return;
      }
      f.vu = vu; f.position = 0;
      vueFiche(f);
      avis(vu ? 'Marqué comme vu' : 'Marqué comme pas vu');
    });
    const bTitre = bouton(f.tmdb ? 'Changer le titre' : 'Trouver le vrai titre', 'crayon', () => vueTitre(f));
    const bEfface = bouton('Supprimer', 'poubelle', () => vueSupprimer(f));
    const bBande = f.tmdb ? [bouton('Bande-annonce', 'bande', () => voirBande(f))] : [];
    const bs = enCours(f)
      ? [bouton('Reprendre à ' + horloge(f.position), 'joue', () => jouer(f, f.position)), bouton('Recommencer', 'debut', () => jouer(f, 0)), ...bBande, bVu, bTitre, bEfface]
      : [bouton('Regarder', 'joue', () => jouer(f, 0)), ...bBande, bVu, bTitre, bEfface];
    const infos = meta(f);
    if (f.note) infos.prepend(e('span', 'note', 'Note : ' + f.note.toFixed(1).replace('.', ',') + ' sur 10'));
    if (f.duree) infos.append(e('span', 'fin', 'Finit à ' + finVers(f.duree - (enCours(f) ? f.position : 0))));
    const texte = f.resume || (f.tmdb ? '' : 'Je ne connais pas encore ce film. Trouve son vrai titre, et je vais chercher l’affiche, les photos et la description.');
    ecran.replaceChildren(e('section', 'fiche' + (f.titre.length > 32 ? ' long' : '') + (f.tmdb ? ' complete' : ''),
      enseigne(f), infos, f.slogan ? e('div', 'slogan', f.slogan) : null, texte ? e('p', '', texte) : null, par, barre, e('div', 'bts' + (bs.length > 5 ? ' serre' : ''), ...bs)), distribution);
    const b = boutons(bs, Math.max(0, bs.findIndex(x => x.textContent === surBouton)));
    changer({
      touche(t) {
        if (t === 'gauche') b.bouger(-1);
        else if (t === 'droite') b.bouger(1);
        else if (t === 'ok') b.ok();
        else if (t === 'lecture') bs[0].onclick();
        else if (t === 'retour') vueAccueil();
      },
    });
    api('film', { id: f.id }).then(d => {
      if (d.realisation.length) par.textContent = 'De ' + d.realisation.join(' et ');
      distribution.append(...d.acteurs.map(acteur));
    }).catch(() => { /* la fiche marche sans la distribution */ });
  }

  // ---- Supprimer : toujours une deuxième question, et c'est « Non » qui est choisi en arrivant ----
  function vueSupprimer(f) {
    let occupe = false;
    const poids = e('p');
    const non = bouton('Non, le garder', '', () => { if (!occupe) vueFiche(f, 'Supprimer'); });
    const oui = bouton('Oui, supprimer', 'poubelle', async () => {
      if (occupe) return;
      occupe = true;
      oui.querySelector('span').textContent = 'Je supprime…';
      try {
        await api('supprimer', { id: f.id });
      } catch (error) {
        occupe = false;
        if (vue === moiVue) vueFiche(f, 'Supprimer');
        avis(error.message);
        return;
      }
      liste.films = liste.films.filter(x => x.id !== f.id);
      avis('« ' + f.titre + ' » est supprimé');
      arriver();
    });
    ecran.replaceChildren(e('section', 'plein sur', e('div', '', e('h1', '', 'Êtes-vous sûr ?'),
      e('p', '', '« ' + f.titre + ' »' + (f.version ? ' (' + f.version.toLowerCase() + ')' : '') + ' va être effacé de la tour pour toujours, avec ses bonus.'), poids, e('div', 'bts', non, oui))));
    const b = boutons([non, oui]);
    const moiVue = {
      touche(t) {
        if (occupe) return;
        if (t === 'gauche') b.bouger(-1);
        else if (t === 'droite') b.bouger(1);
        else if (t === 'ok') b.ok();
        else if (t === 'retour') non.onclick();
      },
    };
    changer(moiVue);
    api('film', { id: f.id }).then(d => {
      if (d.taille) poids.textContent = 'Ça libère environ ' + (d.taille / 1e9).toFixed(1).replace('.', ',') + ' Go.';
    }).catch(() => { /* la question reste bonne sans la taille */ });
  }

  // ---- Bande-annonce : en français d'abord, sinon en anglais ----
  async function voirBande(f) {
    let lecture = null, mCache = 0, pause = false;
    const roue = e('div', 'attend');
    const sorte = e('div', 'sorte', 'Bande-annonce'), plein = e('i'), rond = e('em'), t1 = e('span'), t2 = e('span');
    const osd = e('div', 'osd', sorte, e('h1', '', f.titre), e('div', 'barre', plein, rond), e('div', 'temps', t1, t2));
    // Comme pendant un film : l'interface se montre un moment, et reste là en pause
    function montrer() {
      osd.classList.add('on');
      clearTimeout(mCache);
      if (!pause) mCache = setTimeout(() => osd.classList.remove('on'), 3000);
    }
    function dessiner(ou) {
      const x = ou.total ? Math.min(1, ou.ici / ou.total) : 0;
      plein.style.transform = 'scaleX(' + x + ')'; rond.style.left = 100 * x + '%';
      t1.textContent = horloge(ou.ici); t2.textContent = ou.total ? '-' + horloge(ou.total - ou.ici) : '';
      if (ou.pause !== pause) { pause = ou.pause; montrer(); }
    }
    const moiVue = {
      touche(t) {
        if (t === 'retour') { sortir(); return; }
        if (!lecture || !roue.hidden) return;
        montrer();
        lecture.touche(t);
      },
      cachee: sortir,
    };
    function sortir() {
      if (vue !== moiVue) return;
      clearTimeout(mCache);
      lecture?.arreter();
      boite.hidden = true; boite.replaceChildren();
      vueFiche(f, 'Bande-annonce');
    }
    boite.replaceChildren(roue, osd);
    boite.hidden = false;
    changer(moiVue);
    try {
      const videos = await api('bande', { id: f.id });
      if (vue !== moiVue) return;   // Retour pendant la recherche
      if (!videos.length) { sortir(); avis('Je n’ai pas trouvé de bande-annonce pour ce film'); return; }
      lecture = window.bandeAnnonce(boite, videos, (quoi, video, ou) => {
        if (quoi === 'joue' && !roue.hidden) {
          roue.hidden = true;
          if (video.langue === 'en') sorte.textContent = 'Bande-annonce en anglais';
          montrer();
        }
        if (ou) { dessiner(ou); return; }
        sortir();
        if (quoi === 'rate') avis('La bande-annonce ne veut pas jouer');
      });
    } catch (error) {
      if (vue !== moiVue) return;
      sortir();
      avis(error.message);
    }
  }

  // ---- Changer le titre : on tape, même avec des fautes, et on choisit le bon film ----
  const CLAVIER = ['abcdefgh', 'ijklmnop', 'qrstuvwx', 'yz012345', '6789\'-éè', 'êàâçîôû:'];
  // Le clavier à l'écran. « change » reçoit le nouveau texte ; « ouvert » dit si on peut écrire.
  function faireClavier(titre, texte, change, ouvert = () => true) {
    let y = 0, x = 0;
    const champ = e('div', 'champ');
    const rangs = CLAVIER.map(l => [...l].map(c => touchePour(c, 'tc', () => ecrire(c))));
    rangs.push([touchePour('Espace', 'tc large', () => ecrire(' ')), touchePour('Effacer', 'tc large', effacer), touchePour('Vider', 'tc large', () => poser(''))]);
    function touchePour(nom, classe, action) { const b = e('button', classe, nom); b.onclick = action; return b; }
    function ecrire(c) { if (texte.length <= 80) poser(texte + c); }
    function effacer() { poser(texte.slice(0, -1)); }
    function poser(nouveau) {
      if (!ouvert()) return;
      texte = nouveau;
      montrer();
      change(texte);
    }
    function montrer() { champ.replaceChildren(texte || e('span', 'pale', 'Écris le titre'), e('i')); }
    function versRang(d) {
      if (!rangs[y + d]) return;
      const avant = rangs[y].length;
      y += d;
      x = Math.min(rangs[y].length - 1, Math.floor(x * rangs[y].length / avant));
    }
    montrer();
    return {
      noeud: e('div', 'saisie', e('h1', '', titre), champ, e('div', 'clavier', ...rangs.map(r => e('div', 'rang', ...r)))),
      ecrire, effacer,
      get touche() { return rangs[y][x]; },
      auBord: () => x === rangs[y].length - 1,
      haut: () => versRang(-1), bas: () => versRang(1),
      gauche: () => { x = Math.max(0, x - 1); }, droite: () => { x++; },
    };
  }
  // Le clavier à gauche, une liste à droite : les touches passent de l'un à l'autre
  function deuxCotes(clavier, choixBoite) {
    let cote = 'clavier', choix = 0;
    const lignes = () => [...choixBoite.children];
    function viser() {
      for (const n of ecran.querySelectorAll('.la')) n.classList.remove('la');
      const n = cote === 'clavier' ? clavier.touche : lignes()[choix];
      n.classList.add('la');
      // La liste glisse seulement si le choix sort de l'écran
      const trop = cote === 'clavier' ? 0 : n.offsetTop + n.offsetHeight + 20 - choixBoite.parentNode.clientHeight + choixBoite.offsetTop;
      choixBoite.style.transform = 'translateY(' + -Math.max(0, trop) + 'px)';
    }
    const auClavier = {
      haut: clavier.haut, bas: clavier.bas, gauche: clavier.gauche,
      droite: () => { if (!clavier.auBord()) clavier.droite(); else if (lignes().length) cote = 'liste'; },
      ok: () => clavier.touche.onclick(),
    };
    const aLaListe = {
      haut: () => { choix = Math.max(0, choix - 1); }, bas: () => { choix = Math.min(lignes().length - 1, choix + 1); },
      gauche: () => { cote = 'clavier'; }, ok: () => lignes()[choix].onclick(),
    };
    return {
      lignes, viser,
      nouvelleListe(...noeuds) {
        choixBoite.replaceChildren(...noeuds);
        choix = 0;
        if (!noeuds.length) cote = 'clavier';
        viser();
      },
      touche(t) { (cote === 'clavier' ? auClavier : aLaListe)[t]?.(); },
    };
  }

  function vueTitre(f) {
    let texte = f.propre || '', demande = 0, minuterie = 0, films = [], occupe = false;
    const dit = e('h2', 'dit'), choixBoite = e('div', 'choixfilms');
    const clavier = faireClavier('C’est quel film ?', texte, nouveau => {
      texte = nouveau;
      clearTimeout(minuterie);
      minuterie = setTimeout(chercher, 700);
    }, () => !occupe);
    const cotes = deuxCotes(clavier, choixBoite), lignes = cotes.lignes;
    ecran.replaceChildren(e('section', 'titrer', clavier.noeud, e('div', 'trouves', dit, choixBoite)));

    async function chercher() {
      const moi = ++demande, voulu = texte.trim();
      if (voulu.length < 2) { films = []; montrerFilms('Écris le titre, même avec des fautes'); return; }
      dit.textContent = 'Je cherche…';
      try {
        const r = await api('chercher', { id: f.id, texte: voulu });
        if (moi !== demande) return;
        films = r;
        montrerFilms(films.length ? 'Tu voulais dire…' : 'Je ne trouve pas ce film');
        if (films.length) await ajouterGens(moi);
      } catch (error) {
        console.warn(error);
        if (moi === demande && !films.length) montrerFilms('La recherche ne marche pas en ce moment');
      }
    }
    async function ajouterGens(moi) {
      const qui = await api('gens', { ids: films.map(x => x.id) });
      if (moi !== demande) return;
      films.forEach((x, i) => {
        const g = qui[x.id];
        const bouts = [g?.par ? 'De ' + g.par : '', g?.avec.length ? 'avec ' + g.avec.join(' et ') : ''].filter(Boolean).join(', ');
        if (bouts) lignes()[i].querySelector('.qui').textContent = bouts.charAt(0).toUpperCase() + bouts.slice(1);
      });
    }
    function ligne(x) {
      const img = e('div', 'mini');
      if (x.image) { const i = new Image(); i.alt = ''; i.onerror = () => i.remove(); i.src = x.image; img.append(i); }
      const b = e('button', 'cf', img, e('div', 'cft', e('div', 'nom', x.nom + (x.annee ? ' (' + x.annee + ')' : '')), e('div', 'qui'), e('div', 'res', x.resume)));
      b.onclick = () => prendre(() => api('choisir', { id: f.id, tmdb: x.id }), 'Je vais chercher l’affiche, les photos et la description');
      return b;
    }
    function montrerFilms(titre) {
      dit.textContent = titre;
      const noeuds = films.map(ligne);
      const t = texte.trim();
      if (t.length > 1) {
        const garder = e('button', 'cf garder', 'Aucun de ceux-là : garder « ' + t + ' » comme titre');
        garder.onclick = () => prendre(() => api('nommer', { id: f.id, titre: t }), 'Je change le titre');
        noeuds.push(garder);
      }
      cotes.nouvelleListe(...noeuds);
    }
    async function prendre(action, attente) {
      if (occupe) return;
      occupe = true; demande++; clearTimeout(minuterie);
      dit.textContent = attente + '…';
      choixBoite.classList.add('occupe');
      try {
        Object.assign(f, await action());
        if (vue === moiVue) vueFiche(f);
        avis('C’est fait');
      } catch (error) {
        occupe = false;
        choixBoite.classList.remove('occupe');
        dit.textContent = 'Ça n’a pas marché. Réessaie.';
        avis(error.message);
      }
    }

    const moiVue = {
      touche(t) {
        if (t === 'retour') { vueFiche(f); return; }
        if (occupe) return;
        cotes.touche(t);
        if (vue === moiVue) cotes.viser();
      },
      ecrire: clavier.ecrire, effacer: clavier.effacer,   // le vrai clavier du Mac
      fin() { demande++; clearTimeout(minuterie); },
    };
    changer(moiVue);
    montrerFilms('Écris le titre, même avec des fautes');
    if (texte) chercher().catch(error => console.warn(error));
  }

  // ---- Chercher un film dans ceux de la tour ----
  function vueRecherche(debut) {
    const dit = e('h2', 'dit'), choixBoite = e('div', 'choixfilms');
    const clavier = faireClavier('Chercher un film', debut, montrerTrouves);
    const cotes = deuxCotes(clavier, choixBoite);
    ecran.replaceChildren(e('section', 'titrer', clavier.noeud, e('div', 'trouves', dit, choixBoite)));

    function ligne(f) {
      const img = e('div', 'mini');
      if (f.affiche) { const i = new Image(); i.alt = ''; i.loading = 'lazy'; i.onerror = () => i.remove(); i.src = image(f, 'Primary', Math.round(160 * fin)); img.append(i); }
      const details = [f.duree ? duree(f.duree) : '', f.genres.slice(0, 3).join(', '), f.version].filter(Boolean).join(' · ');
      const b = e('button', 'cf', img, e('div', 'cft', e('div', 'nom', f.titre + (f.annee ? ' (' + f.annee + ')' : '')), e('div', 'qui', details), e('div', 'res', f.resume)));
      b.onclick = () => { place.film = f.id; place.rangee = ''; vueFiche(f); };
      return b;
    }
    function compter(n) {
      if (!n) return 'Tu n’as pas ce film';
      return n === 1 ? '1 film trouvé' : n + ' films trouvés';
    }
    function montrerTrouves(texte) {
      const trouves = window.chercherFilms(liste.films, texte);
      dit.textContent = texte.trim() ? compter(trouves.length) : 'Écris un bout du titre';
      cotes.nouvelleListe(...trouves.slice(0, 30).map(ligne));
    }
    changer({
      touche(t) {
        if (t === 'retour') { vueAccueil(); return; }
        const moi = vue;
        cotes.touche(t);
        if (vue === moi) cotes.viser();
      },
      ecrire: clavier.ecrire, effacer: clavier.effacer,
    });
    montrerTrouves(debut);
  }

  // ---- Lecteur ----
  const essai = document.createElement('video');
  const peut = t => essai.canPlayType(t) !== '';
  const VIDEO = [['h264', 'video/mp4; codecs="avc1.640028"'], ['hevc', 'video/mp4; codecs="hvc1.1.6.L120.90"'], ['vp9', 'video/webm; codecs="vp9"'], ['vp8', 'video/webm; codecs="vp8"'], ['av1', 'video/mp4; codecs="av01.0.08M.08"']].filter(x => peut(x[1])).map(x => x[0]);
  const AUDIO = [['aac', 'audio/mp4; codecs="mp4a.40.2"'], ['mp3', 'audio/mpeg'], ['opus', 'audio/webm; codecs="opus"'], ['vorbis', 'audio/webm; codecs="vorbis"'], ['flac', 'audio/flac'], ['ac3', 'audio/mp4; codecs="ac-3"'], ['eac3', 'audio/mp4; codecs="ec-3"']].filter(x => peut(x[1])).map(x => x[0]);

  let promesseHls = null;
  function chargerHls() {
    if (!promesseHls) promesseHls = new Promise((ok, non) => {
      const s = document.createElement('script');
      s.src = '/lib/hls.light.min.js';
      s.onload = () => ok(window.Hls);
      s.onerror = () => { promesseHls = null; non(new Error('Le lecteur ne se charge pas')); };
      document.head.append(s);
    });
    return promesseHls;
  }

  function jouer(f, depart) {
    let l = null, hls = null, ferme = false, tour = 0, cible = null, nbSauts = 0, dernierSaut = 0;
    let mCible = 0, mCache = 0, mAttend = 0, mReprise = 0, menu = null, rang = null, reculDirect = false;
    let rendu = depart || 0;   // où on est dans le film, même quand la vidéo a planté ou se recharge
    let choixIci = {}, aJoue = false, reprises = 0, panneA = -1, netteArret = null;
    const video = e('video');
    video.autoplay = true;
    const roue = e('div', 'attend');
    const plein = e('i'), rond = e('em'), t1 = e('span'), t2 = e('span');
    const bPause = bouton('Pause', 'pause', () => basculer());
    const bLangue = bouton('Réglages', 'langue', () => ouvrirMenu());
    const bDebut = bouton('Recommencer', 'debut', () => { cible = 0; sauter(); });
    const osd = e('div', 'osd', e('h1', '', f.titre), e('div', 'barre', plein, rond), e('div', 'temps', t1, t2), e('div', 'bts', bPause, bLangue, bDebut));
    boite.replaceChildren(video, roue, osd);
    place.film = f.id; place.rangee = 'suite';
    boite.hidden = false;

    const total = () => f.duree || (Number.isFinite(video.duration) ? video.duration : 0);
    const ici = () => cible === null ? video.currentTime : cible;
    function dessiner() {
      const p = ici(), d = total(), x = d ? Math.min(1, p / d) : 0;
      plein.style.transform = 'scaleX(' + x + ')';
      rond.style.left = 100 * x + '%';
      t1.textContent = horloge(p);
      t2.textContent = d ? '-' + horloge(d - p) : '';
    }
    function montrer(ms) {
      osd.classList.add('on');
      dessiner();
      clearTimeout(mCache);
      mCache = setTimeout(() => { if (!video.paused && !menu && cible === null) cacher(); }, ms || 4000);
    }
    function cacher() { osd.classList.remove('on'); if (rang) { rang.tous[rang.ici].classList.remove('la'); rang = null; } }
    function etatPause() {
      bPause.replaceChildren(icone(video.paused ? 'joue' : 'pause'), e('span', '', video.paused ? 'Lecture' : 'Pause'));
    }
    function basculer() {
      if (video.paused) video.play().catch(() => { /* l'erreur arrive aussi par l'événement « error » */ });
      else video.pause();
      montrer();
    }
    // Chaque appui avance de 10 secondes ; si on garde le doigt dessus, ça va de plus en plus vite
    function avancer(sens) {
      const t = Date.now();
      nbSauts = t - dernierSaut < 600 ? nbSauts + 1 : 0;
      dernierSaut = t;
      let pas = 10;
      if (nbSauts > 20) pas = 60; else if (nbSauts > 6) pas = 30;
      cible = Math.max(0, Math.min((total() || Infinity) - 5, ici() + sens * pas));
      montrer();
      clearTimeout(mCible);
      mCible = setTimeout(sauter, 450);
    }
    function sauter() {
      if (cible === null) return;
      clearTimeout(mCible);
      rendu = cible;
      video.currentTime = cible;
      cible = null;
      montrer();
    }

    async function envoyerSuivi(quoi) {
      if (!l) return;
      const position = cible === null ? rendu : cible;
      if (quoi !== 'debut' && position > 0) f.position = Math.round(position);
      f.quand = new Date().toISOString();
      await api('suivi', { quoi, id: f.id, session: l.session, source: l.source, type: l.type, piste: l.piste, position, pause: video.paused }, quoi === 'fin');
    }
    // Un suivi raté n'arrête pas le film : le prochain rattrape
    function suivre(quoi) { envoyerSuivi(quoi).catch(() => {}); }

    function lancer(position, choix) {
      const moi = tour + 1;
      preparer(position, choix).catch(error => { if (moi === tour) incident(error.message); });
    }
    // La tour est lente ou le Wi-Fi a hoqueté : on reprend au même endroit, en attendant de plus en plus (30 secondes en tout)
    function incident(texte) {
      if (ferme) return;
      if (Math.abs(rendu - panneA) > 30) reprises = 0;
      panneA = rendu;
      if (reprises >= 5 || /ne peut pas lire|plus branché/.test(texte)) { echec(texte); return; }
      roue.hidden = false;
      clearTimeout(mReprise);
      mReprise = setTimeout(() => lancer(rendu, choixIci), 1000 * 2 ** reprises);
      reprises++;
    }
    async function preparer(position, choix) {
      const moi = ++tour;
      clearTimeout(mReprise);
      rendu = position || 0;
      choixIci = choix;
      roue.hidden = false;
      const avant = envoyerSuivi('fin').catch(() => {});
      if (hls) { hls.destroy(); hls = null; }
      await Promise.race([avant, new Promise(ok => { setTimeout(ok, 3000); })]);
      if (ferme || moi !== tour) return;
      const suite = await api('lecture', { id: f.id, video: VIDEO, audio: AUDIO, position, direct: !reculDirect, ...choix });
      if (ferme || moi !== tour) return;
      l = suite;
      if (!f.duree) f.duree = l.film.duree;
      video.replaceChildren();
      if (l.vtt) {
        const s = e('track');
        s.kind = 'subtitles'; s.src = avecJeton(l.vtt); s.default = true;
        // Un peu plus haut que le bord : certaines télés coupent l'image
        s.onload = () => { for (const c of s.track.cues) c.line = -1 - c.text.split('\n').length; };
        video.append(s);
      }
      video.onloadedmetadata = () => { if (rendu > 0 && l.type === 'direct') video.currentTime = rendu; reglerImage(); };
      if (l.type === 'direct') { video.src = avecJeton(l.url); }
      else {
        const Hls = await chargerHls();
        if (ferme || moi !== tour) return;
        hls = new Hls({
          startPosition: position || 0, maxBufferLength: 30, backBufferLength: 30,
          xhrSetup: x => { if (jeton) x.setRequestHeader('x-token', jeton); },
          // La tour peut prendre quelques secondes à préparer le premier morceau
          fragLoadPolicy: { default: { maxTimeToFirstByteMs: 40000, maxLoadTimeMs: 120000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 } } },
        });
        let reparations = 0;
        hls.on(Hls.Events.ERROR, (_, x) => {
          if (!x.fatal) return;
          if (x.type === Hls.ErrorTypes.MEDIA_ERROR && reparations++ < 2) hls.recoverMediaError();
          else incident('La lecture a arrêté');
        });
        hls.loadSource(l.url);
        hls.attachMedia(video);
      }
      suivre('debut');
      video.play().catch(() => { /* voir l'événement « error » */ });
    }

    // Un DVD est agrandi par nous (image.js). Les sous-titres en texte sont dessinés par la télé, sous notre image : on la laisse faire.
    // Jamais dans l'app de la télé : lire l'image du film avec la carte graphique ferme l'app (vu sur la Fire TV le 25 déc. 2026).
    const petite = () => !window.ReactNativeWebView && video.videoHeight > 0 && video.videoHeight < 900 && !l?.vtt;
    function reglerImage() {
      if (netteArret) { netteArret(); netteArret = null; }
      if (ferme || !petite() || lireLocal('image') !== 'essai') return;
      netteArret = window.agrandirImage(video, () => { netteArret = null; ecrireLocal('image', 'normale'); });
    }

    function echec(texte) {
      if (ferme) return;
      const p = f.position;
      quitter();
      message('Ce film ne joue pas', texte + '. Appuie sur OK pour réessayer, ou sur Retour.', () => jouer(f, p), () => vueFiche(f));
    }

    function quitter() {
      if (ferme) return;
      ferme = true;
      [mCible, mCache, mAttend, mReprise].forEach(clearTimeout);
      clearInterval(regulier);
      suivre('fin');
      if (netteArret) netteArret();
      if (hls) hls.destroy();
      video.removeAttribute('src'); video.load();   // libère le décodeur de la télé
      boite.hidden = true; boite.replaceChildren();
    }
    function sortir() { quitter(); vueFiche(f); }

    video.onerror = () => {
      if (ferme || l?.type !== 'direct') return;
      // Un film qui jouait est lisible : c'est la connexion qui a coupé
      const code = video.error?.code;
      if (code === MediaError.MEDIA_ERR_NETWORK || (aJoue && code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED)) { incident('La tour ne répond plus'); return; }
      // La télé ne lit pas ce fichier tel quel : la tour change le contenant, sans refaire l'image si possible
      if (reculDirect) return echec('La télé ne peut pas lire ce fichier');
      reculDirect = true;
      lancer(rendu, { piste: l.piste, sousTitre: l.sousTitre });
    };
    video.onwaiting = () => { clearTimeout(mAttend); mAttend = setTimeout(() => { roue.hidden = false; }, 500); };
    video.onplaying = () => { aJoue = true; clearTimeout(mAttend); roue.hidden = true; montrer(2500); };
    video.oncanplay = () => { clearTimeout(mAttend); roue.hidden = true; };
    video.onseeked = () => { clearTimeout(mAttend); roue.hidden = true; rendu = video.currentTime; suivre('avance'); };
    video.onplay = () => { etatPause(); suivre('avance'); };
    video.onpause = () => { etatPause(); if (!ferme && !video.ended) suivre('avance'); };
    video.ontimeupdate = () => {
      if (!video.error && !video.seeking && video.readyState >= 2) rendu = video.currentTime;
      if (osd.classList.contains('on')) dessiner();
    };
    video.onended = () => { f.vu = true; quitter(); f.position = 0; vueFiche(f); };
    const regulier = setInterval(() => { if (!video.paused) suivre('avance'); }, 10000);

    // ---- Langue et sous-titres ----
    function ouvrirMenu() {
      const p = l.film.pistes, ops = [];
      const op = (texte, actif, action) => {
        const b = e('button', 'op', e('span', '', texte));
        if (actif) b.append(icone('coche'));
        b.onclick = () => { fermerMenu(); if (!actif) action(); };
        ops.push(b);
        return b;
      };
      const boiteMenu = e('div', 'choix');
      if (p.audio.length > 1) boiteMenu.append(e('h2', '', 'Langue'), e('div', '', ...p.audio.map(a => op(a.nom, a.index === l.piste, () => changerPiste(a.index, l.sousTitre)))));
      const francaises = p.audio.filter(a => a.langue === 'fr'), iciPiste = francaises.find(a => a.index === l.piste);
      // Le fichier ne dit pas toujours laquelle est du Québec : on peut le dire en l'écoutant
      if (francaises.length > 1 && iciPiste) boiteMenu.append(e('div', '', iciPiste.region === 'qc' ? op('Ce n’est pas celle du Québec', false, () => marquerQuebec(null)) : op('C’est celle du Québec', false, () => marquerQuebec(l.piste))));
      if (p.sousTitres.length) boiteMenu.append(e('h2', '', 'Sous-titres'), e('div', '', op('Aucun', l.sousTitre < 0, () => changerPiste(l.piste, -1)), ...p.sousTitres.map(s => op(s.nom, s.index === l.sousTitre, () => changerPiste(l.piste, s.index)))));
      if (petite()) boiteMenu.append(e('h2', '', 'Image'), e('div', '', ...[['Normale', 'normale'], ['Plus nette', 'essai']].map(([nom, choix]) => op(nom, !!netteArret === (choix === 'essai'), () => { ecrireLocal('image', choix); reglerImage(); }))));
      if (!ops.length) boiteMenu.append(e('h2', '', 'Langue'), e('div', '', op(p.audio[0]?.nom || 'Une seule piste', true, () => {})));
      boite.append(boiteMenu);
      menu = { noeud: boiteMenu, b: boutons(ops, Math.max(0, ops.findIndex(o => o.querySelector('svg')))) };
      montrer();
    }
    function fermerMenu() { menu.noeud.remove(); menu = null; montrer(); }
    async function marquerQuebec(piste) {
      try {
        l.film.pistes = await api('quebec', { id: f.id, piste });
        ecrireLocal('region', piste === null ? '' : 'qc');
        avis(piste === null ? 'C’est noté' : 'C’est noté : Français (QC)');
      } catch (error) { avis(error.message); }
    }
    function changerPiste(piste, sousTitre) {
      const a = l.film.pistes.audio.find(x => x.index === piste);
      if (a && piste !== l.piste) { ecrireLocal('langue', a.langue); ecrireLocal('region', a.region || (l.film.pistes.audio.some(x => x.region) ? 'autre' : '')); }
      lancer(ici(), { piste, sousTitre });
    }

    // Les touches, selon ce qui est à l'écran : le menu, les boutons du bas, ou juste le film
    const quitterRang = () => { rang.tous[rang.ici].classList.remove('la'); rang = null; };
    function bougerMenu(d) {
      menu.b.bouger(d);
      menu.b.tous[menu.b.ici].scrollIntoView({ block: 'nearest' });
    }
    const touchesMenu = { haut: () => bougerMenu(-1), bas: () => bougerMenu(1), ok: () => menu.b.ok(), retour: fermerMenu, gauche: fermerMenu };
    const touchesRang = {
      gauche: () => { rang.bouger(-1); montrer(6000); }, droite: () => { rang.bouger(1); montrer(6000); },
      ok: () => rang.ok(), haut: () => { quitterRang(); montrer(); }, bas: () => montrer(6000), retour: cacher,
      lecture: basculer, avance: () => avancer(1), recule: () => avancer(-1),
    };
    const choisirRang = () => { rang = boutons([bPause, bLangue, bDebut].filter(b => !b.hidden)); montrer(6000); };
    const touchesFilm = {
      gauche: () => avancer(-1), droite: () => avancer(1), recule: () => avancer(-1), avance: () => avancer(1),
      ok: () => { if (cible === null) basculer(); else sauter(); },
      lecture: basculer, haut: choisirRang, bas: choisirRang, retour: sortir,
    };
    function touchesIci() {
      if (menu) return touchesMenu;
      return rang ? touchesRang : touchesFilm;
    }

    changer({
      touche(t) { if (l || t === 'retour') touchesIci()[t]?.(); },
      cachee: sortir,   // l'app passe en arrière-plan : on arrête le film, la place est gardée
      fin: quitter,
    });
    // On garde la dernière langue choisie, si ce film l'a. En français, celle du Québec passe d'abord, sauf si une autre a été choisie.
    async function pisteVoulue() {
      const langue = lireLocal('langue');
      if (!langue) return {};
      try {
        const memes = (await api('film', { id: f.id })).pistes.audio.filter(x => x.langue === langue);
        const region = lireLocal('region') || 'qc';
        const a = memes.find(x => x.region === region) || memes[0];
        return a ? { piste: a.index } : {};
      } catch (error) {
        console.warn(error);   // tant pis pour la langue, le film joue quand même
        return {};
      }
    }
    async function commencer() {
      const choix = await pisteVoulue();
      if (!ferme) await preparer(depart, choix);
    }
    commencer().catch(error => incident(error.message));
  }

  // ---- Messages plein écran ----
  function message(titre, texte, ok, retour) {
    ecran.replaceChildren(e('section', 'plein', e('div', '', e('h1', '', titre), e('p', '', texte))));
    changer({ touche(t) { if (t === 'ok' && ok) ok(); else if (t === 'retour') (retour || fermerApp)(); } });
  }

  function vueCode(r) {
    const adresse = location.hostname + ':' + r.port;
    const section = e('section', 'plein', e('div', '', e('h1', '', 'On branche tes films'),
      e('p', '', 'Scanne avec ton iPhone, connecte-toi à Jellyfin, puis accepte ce code. C\'est à faire une seule fois.'), e('div', 'code', r.code)));
    const q = window.qrcode(0, 'M');
    q.addData(location.protocol + '//' + adresse + '/web/#/quickconnect?code=' + r.code, 'Byte');
    q.make();
    const i = new Image();
    i.alt = 'Code à scanner'; i.src = q.createDataURL(8, 0);
    section.append(e('div', 'qr', i));
    ecran.replaceChildren(section);
  }

  // ---- Départ ----
  let mDepart = 0, codeMontre = '';
  async function demarrer() {
    clearTimeout(mDepart);
    let r;
    try {
      r = await api('etat');
      if (r.etape === 'pret') { liste = await api('films'); return arriver(); }
    } catch (error) {
      console.warn(error);
      r = { etape: 'injoignable' };
    }
    if (r.etape === 'code') {
      if (r.code !== codeMontre) { codeMontre = r.code; vueCode(r); changer({ touche(t) { if (t === 'retour') fermerApp(); } }); }
    } else {
      codeMontre = '';
      if (r.etape === 'compte') message('Presque prêt', 'Sur ton Mac, ouvre ' + location.hostname + ':' + r.port + ' et crée ton compte Jellyfin. Cet écran va avancer tout seul.');
      else message('Je cherche tes films', 'La tour ne répond pas encore. Je réessaie tout seul.');
    }
    mDepart = setTimeout(demarrer, r.etape === 'code' ? 2500 : 5000);
  }
  function arriver() {
    codeMontre = '';
    if (liste.films.length) return vueAccueil();
    montrerFond(null);
    if (liste.dvd) message('Ton film s’en vient', liste.dvd + '. Il va apparaître ici tout seul quand il sera prêt.');
    else message('Pas encore de film', 'Mets un DVD dans la tour. Le film va apparaître ici quand il sera prêt.');
    mDepart = setTimeout(demarrer, 15000);
  }

  // ---- Télécommande ----
  const TOUCHES = {
    ArrowLeft: 'gauche', ArrowRight: 'droite', ArrowUp: 'haut', ArrowDown: 'bas', Enter: 'ok', ' ': 'lecture',
    Backspace: 'retour', Escape: 'retour', GoBack: 'retour', BrowserBack: 'retour',
    MediaPlayPause: 'lecture', MediaPlay: 'lecture', MediaPause: 'lecture', MediaRewind: 'recule', MediaFastForward: 'avance',
  };
  const CODES = { 13: 'ok', 27: 'retour', 37: 'gauche', 38: 'haut', 39: 'droite', 40: 'bas', 179: 'lecture', 227: 'recule', 228: 'avance' };
  let dernierRetour = 0;
  function touche(t) {
    // Le Retour de la télé peut arriver par la page et par l'app : un seul compte
    if (t === 'retour') {
      const double = Date.now() - dernierRetour < 250;
      dernierRetour = Date.now();
      if (double) return;
    }
    vue.touche(t);
  }
  document.addEventListener('keydown', ev => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (vue.ecrire && boite.hidden) {
      if (ev.key === 'Backspace') { ev.preventDefault(); vue.effacer(); return; }
      if (ev.key.length === 1) { ev.preventDefault(); vue.ecrire(ev.key); return; }
    }
    if (vue.commencer && boite.hidden && /^[\p{L}\p{N}]$/u.test(ev.key)) { ev.preventDefault(); vue.commencer(ev.key); return; }
    const t = TOUCHES[ev.key] || CODES[ev.keyCode];
    if (!t) return;
    ev.preventDefault();
    if (ev.repeat && (t === 'ok' || t === 'retour' || t === 'lecture')) return;
    touche(t);
  });
  // L'app de la télé recharge la page seulement si elle ne donne plus signe de vie
  if (window.ReactNativeWebView) {
    const vivant = () => window.ReactNativeWebView.postMessage('vivant');
    vivant();
    setInterval(vivant, 4000);
  }
  window.cineTouche = touche;   // appelé par l'app de la télé (vega/cine/App.tsx)

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (window.ReactNativeWebView) vue.cachee?.();
    } else if (boite.hidden) demarrer().catch(error => avis(error.message));   // de retour : la liste a pu changer
  });
  demarrer().catch(error => avis(error.message));
})();
