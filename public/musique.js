// Page Musique : le dossier de musique de la Z200, comme une clé USB ouverte sur le Mac. Pour regarder seulement.
// Dehors, un dossier par album avec sa pochette. Dedans, ses disques (CD1, CD2…), ses chansons, puis son cover.jpg à la fin.
(function () {
  var LOT = 90;              // tuiles ajoutées à la fois : « Solo » a des milliers de chansons, et la tablette est vieille
  var dossiers = [], chemin = [],   // chemin : les dossiers ouverts, l'un dans l'autre, avec la place où on était rendu
     onglet = 'artistes', sansSeul = false, trouves = null, tour = 0, demande = 0;
  var grille = $('mqGrille'), dedans = $('mqDedans');

  function s(n) { return n > 1 ? 's' : ''; }
  function simple(t) { t = t.toLowerCase(); return t.normalize ? t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '') : t; }
  function vignette(d, f, v) {
    return '/f/musique/vignette?d=' + encodeURIComponent(d) + '&f=' + encodeURIComponent(f) + '&v=' + v + (TOKEN ? '&token=' + encodeURIComponent(TOKEN) : '');
  }
  // o : { nom, sous, image, i (numéro du dossier à ouvrir, sinon c'est un fichier), disque ('oui', ou 'fait' avec la pochette de l'album) }
  function tuile(o) {
    var dossier = o.i !== undefined, bal = dossier ? 'a' : 'div';
    return '<' + bal + (dossier ? ' href="#" data-i="' + o.i + '"' : '') + ' class="mq-t' + (dossier ? '' : ' f') + (o.disque ? ' disque ' + o.disque : '') + '">' +
      '<span class="mq-im">' + (o.image ? '<img alt="" src="' + esc(o.image) + '">' : '') + '<svg class="li"><use href="#i-' + (dossier ? 'dossier' : 'note') + '"/></svg></span>' +
      '<b>' + esc(o.nom) + '</b>' + (o.sous ? '<small>' + esc(o.sous) + '</small>' : '') + '</' + bal + '>';
  }
  function chansons(n) { return n + ' chanson' + s(n); }

  // Remplit une grille par lots, à mesure qu'on descend
  function remplir(boite, liste, faire) {
    boite.innerHTML = ''; boite.scrollTop = 0;
    var n = 0;
    function lot() {
      var h = liste.slice(n, n + LOT).map(faire).join('');
      n += LOT;
      boite.insertAdjacentHTML('beforeend', h);
    }
    boite.onscroll = function () { while (n < liste.length && boite.scrollTop + boite.clientHeight > boite.scrollHeight - 900) lot(); };
    lot();
    setTimeout(boite.onscroll, 0);
  }
  // Pas d'image dans la chanson : l'icône de note prend sa place
  document.addEventListener('error', function (e) {
    var im = e.target;
    if (im && im.tagName === 'IMG' && im.parentNode && im.parentNode.className === 'mq-im') im.parentNode.removeChild(im);
  }, true);

  // Les dossiers à montrer, dans chaque section
  function choisir() {
    var mots = simple($('mqCherche').value).split(/\s+/).filter(Boolean), l = { artistes: [], albums: [] };
    dossiers.forEach(function (d) {
      if (sansSeul && d.pochette && !d.gris) return;
      var t = simple(d.chemin);
      if (!mots.length || (trouves && trouves[d.chemin]) || mots.every(function (m) { return t.indexOf(m) >= 0; })) l[d.artiste ? 'artistes' : 'albums'].push(d);
    });
    return l;
  }
  // Solo, Rebassed et Humour d'abord, puis les artistes
  function aPart(d) { return !d.dans || simple(d.chemin) === 'humour/humour'; }

  function montrerListe() {
    var tout = choisir(), autre = onglet === 'albums' ? 'artistes' : 'albums';
    // Une recherche qui trouve seulement dans l'autre section la montre, sans changer celle qui est choisie
    var vu = !tout[onglet].length && tout[autre].length ? autre : onglet, l = tout[vu];
    if (vu === 'artistes') l = l.filter(aPart).concat(l.filter(function (d) { return !aPart(d); }));
    var ong = $('mqOng').getElementsByTagName('a');
    for (var i = 0; i < ong.length; i++) {
      var o = ong[i].getAttribute('data-o');
      ong[i].className = o === vu ? 'on' : '';
      ong[i].innerHTML = (o === 'albums' ? 'Albums' : 'Artistes') + '<small>' + tout[o].length + '</small>';
    }
    var sans = dossiers.filter(function (d) { return !d.pochette || d.gris; }).length;
    $('mqSans').style.display = sans || sansSeul ? '' : 'none';
    $('mqSans').textContent = sans + ' sans pochette';
    $('mqSans').className = 'pt-b' + (sansSeul ? ' on' : '');
    if (!l.length) {
      grille.onscroll = null;
      grille.innerHTML = '<div class="mq-vide">' + (dossiers.length ? 'Aucun dossier trouvé.' : 'Aucune musique pour l\'instant.') + '</div>';
      return;
    }
    remplir(grille, l, function (d) {
      var dans = d.dans && simple(d.dans) !== simple(d.nom) ? d.dans + ' · ' : '';
      return tuile({ i: dossiers.indexOf(d), nom: d.nom, sous: dans + chansons(d.n), image: d.pochette ? vignette(d.chemin, d.pochette, d.v) : '' });
    });
  }

  function charger() {
    api('POST', '/api/musique/action/dossiers', {}, function (r) {
      if (!r || !r.ok) {
        if (!dossiers.length) grille.innerHTML = '<div class="mq-vide">Le dossier de musique ne répond pas.</div>';
        return toast((r && r.error) || 'Erreur', true);
      }
      // Rien de nouveau : on ne touche pas à la grille, pour ne pas perdre où on était rendu
      if (dossiers.length && JSON.stringify(r.result) === JSON.stringify(dossiers)) return;
      dossiers = r.result;
      montrerListe();
    });
  }

  function montrerDossier(x) {
    var l = x.disques.map(function (d, i) {
      var fait = !d.pochette && x.pochette;   // pas d'image de disque : on en fait un avec la pochette de l'album
      return { i: i, nom: d.nom, sous: chansons(d.n), disque: fait ? 'fait' : 'oui', image: fait ? vignette(x.chemin, x.pochette, x.v) : d.pochette ? vignette(d.chemin, d.pochette, d.v) : '' };
    });
    x.chansons.concat(x.pochette ? [x.pochette] : []).forEach(function (f) { l.push({ nom: f, image: vignette(x.chemin, f, x.v) }); });
    $('mqListe').style.display = 'none'; $('mqDossier').style.display = '';
    $('mqNom').textContent = x.nom;
    $('mqSous').textContent = (x.dans ? x.dans + ' · ' : '') + chansons(x.n) + (x.pochette && !x.gris ? '' : ' · sans pochette');
    remplir(dedans, l, tuile);
  }
  function entrer(d, y) {
    var moi = ++demande;
    api('POST', '/api/musique/action/ouvrir', { chemin: d.chemin }, function (r) {
      if (moi !== demande) return;
      if (!r || !r.ok) { toast((r && r.error) || 'Erreur', true); return charger(); }
      chemin.push({ x: r.result, y: y });
      montrerDossier(r.result);
    });
  }
  function sortir() {
    demande++;
    if (!chemin.length) return;
    var y = chemin.pop().y;    // on revient exactement où on était
    if (chemin.length) { montrerDossier(chemin[chemin.length - 1].x); dedans.scrollTop = y; return; }
    $('mqDossier').style.display = 'none'; $('mqListe').style.display = '';
    dedans.innerHTML = '';
    grille.scrollTop = y;
  }
  function toucher(boite, liste) {
    boite.onclick = function (e) {
      var a = e.target.closest('a[data-i]');
      if (!a) return;
      e.preventDefault();
      entrer(liste()[+a.getAttribute('data-i')], boite.scrollTop);
    };
  }
  toucher(grille, function () { return dossiers; });
  toucher(dedans, function () { return chemin[chemin.length - 1].x.disques; });
  $('mqRetour').onclick = sortir;
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && $('v-musique').className.indexOf(' on') >= 0) sortir();
  });
  $('mqOng').onclick = function (e) {
    var a = e.target.closest('a[data-o]');
    if (!a) return;
    onglet = a.getAttribute('data-o');
    montrerListe();
  };
  $('mqSans').onclick = function () { sansSeul = !sansSeul; montrerListe(); };
  $('mqCherche').oninput = function () {
    var moi = ++tour, texte = this.value.trim();
    trouves = null;
    setTimeout(function () {
      if (moi !== tour) return;
      montrerListe();
      if (texte.length < 2) return;
      api('POST', '/api/musique/action/chercher', { texte: texte }, function (r) {
        if (moi !== tour || !r || !r.ok) return;
        trouves = {};
        r.result.forEach(function (c) { trouves[c] = true; });
        montrerListe();
      });
    }, 250);
  };

  window.mqOuvrir = charger;
  // La page n'apparaît que si la musique est sur ce serveur (la Z200)
  api('GET', '/api/musique/status', null, function (r) {
    if (!r || !r.pret) return;
    $('navMusique').setAttribute('data-v', 'musique'); $('navMusique').style.display = '';
  });
})();
