// Machine à rebasser (dans la page Musique) : choisir une chanson, voir ses Hz, choisir les siens, écouter, puis garder.
// Sous les Hz, un avis dit en direct si ça va bien sonner. C'est un conseil : il ne bloque rien.
(function () {
  var page = $('mqMachine'), corps = $('rbCorps'), id = '', chanson = null, essai = null, tour = 0, force = null, travaille = false;
  var FORCES = [['', 'Automatique'], [0, 'Comme l\'originale'], [3, 'Fort'], [6, 'Très fort']];

  function jeton(debut) { return TOKEN ? debut + 'token=' + encodeURIComponent(TOKEN) : ''; }
  function action(nom, o, cb) {
    api('POST', '/api/rebassed/action/' + nom, o, function (r) {
      if (!r || !r.ok) toast((r && r.error) || 'Erreur', true);
      cb(r && r.ok ? r.result : null);
    });
  }
  function envoyer(adresse, fichier, cb) {
    var x = new XMLHttpRequest();
    x.open('POST', adresse + jeton(adresse.indexOf('?') < 0 ? '?' : '&'));
    x.upload.onprogress = function (e) { if (e.lengthComputable && $('rbDit')) $('rbDit').textContent = 'J\'envoie ta chanson… ' + Math.round(100 * e.loaded / e.total) + ' %'; };
    x.onload = function () {
      var r = null;
      try { r = JSON.parse(x.responseText); } catch (e) { /* réponse coupée */ }
      if (!r || !r.ok) toast((r && r.error) || 'Erreur', true);
      cb(r && r.ok ? r.result : null);
    };
    x.onerror = function () { toast('Serveur injoignable', true); cb(null); };
    x.send(fichier);
  }
  function attendre(texte) { travaille = true; corps.innerHTML = '<div class="mq-vide" id="rbDit">' + esc(texte) + '</div>'; }

  // ---- 1. La chanson ----
  function choisir() {
    travaille = false; chanson = essai = null;
    $('rbSous').textContent = 'Choisis une chanson. L\'originale ne change jamais.';
    corps.innerHTML = '<div class="rb-haut"><input class="mq-cherche" id="rbCherche" type="search" aria-label="Chercher une chanson de la tour" placeholder="Une chanson de la tour" autocomplete="off">' +
      '<label class="pt-b rb-or">Ajouter un fichier<input type="file" id="rbFichier" accept="audio/*,.flac,.mp3,.wav,.m4a"></label></div><div class="rb-liste" id="rbListe"></div>';
    $('rbCherche').oninput = function () {
      var moi = ++tour, t = this.value.trim();
      setTimeout(function () {
        if (moi !== tour) return;
        if (t.length < 2) { $('rbListe').innerHTML = ''; return; }
        api('POST', '/api/rebassed/action/chercher', { texte: t }, function (r) {
          if (moi !== tour || !$('rbListe')) return;
          var l = (r && r.ok && r.result) || [];
          $('rbListe').innerHTML = l.map(function (c) { return '<button data-c="' + esc(c.chemin) + '"><b>' + esc(c.nom) + '</b><small>' + esc(c.dans === '.' ? '' : c.dans) + '</small></button>'; }).join('') || '<div class="mq-vide">Aucune chanson trouvée.</div>';
        });
      }, 300);
    };
    $('rbListe').onclick = function (e) {
      var b = e.target.closest('button[data-c]');
      if (b) analyser({ chemin: b.getAttribute('data-c') });
    };
    $('rbFichier').onchange = function () {
      var f = this.files[0];
      if (!f) return;
      attendre('J\'envoie ta chanson…');
      envoyer('/f/rebassed/ajouter?nom=' + encodeURIComponent(f.name), f, function (r) { if (r) analyser({ id: r.id }); else choisir(); });
    };
  }
  function analyser(o) {
    tour++;
    attendre('J\'écoute les basses…');
    action('analyser', o, function (r) {
      if (!r) return choisir();
      id = r.id; chanson = r;
      chanson.bons = r.vers; chanson.vers = r.vers.slice();
      force = null;
      regler();
    });
  }

  // ---- 2. Les Hz ----
  function rond(v) { return Math.max(15, Math.round(v)); }
  function choix(l, attribut) { return '<div class="rg-seg">' + l.map(function (x) { return '<a ' + attribut + '="' + esc(x[0]) + '"' + (x[2] ? ' class="on"' : '') + '>' + esc(x[1]) + '</a>'; }).join('') + '</div>'; }
  function virgule(v) { return String(v).replace('.', ','); }

  // De combien de demi-tons deux basses peuvent s'écarter en sonnant juste : pareil, une quarte, une quinte ou une octave.
  // Les bonnes versions rebassed le font : 52 et 61 Hz descendus à 29 et 46 s'écartent d'une quarte.
  var JUSTES = [0, 5, 7, 12];
  // L'écart entre deux Hz, en demi-tons (12 = une octave)
  function ecart(de, vers) { return 12 * Math.log(vers / de) / Math.LN2; }
  function liste(l) { return l.map(function (v) { return virgule(v); }).join(' et '); }
  // Ce qui ne va pas avec les Hz choisis, du plus grave au moins grave, et les Hz à mettre à la place
  function avis() {
    var n = chanson.notes.map(function (x) { return x.hz; }), v = chanson.vers, mal = [], attention = [];
    if (v.some(function (x) { return !(x >= 15 && x <= 120); })) return { mal: ['Écris un nombre entre 15 et 120.'], attention: [], bons: chanson.bons };
    var e = n.map(function (x, i) { return ecart(x, v[i]); }), loin = Math.min.apply(null, e), haut = Math.max.apply(null, e);
    // Pour mesurer les décibels à la note où le système est le plus fort
    var meme = v.length > 1 && v.every(function (x) { return x === v[0]; }), comparer = meme ? 0 : v.length;
    if (meme) attention.push('Parfait pour mesurer les dB. Pour écouter, ça peut sonner faux avec la chanson.');
    for (var i = 1; i < comparer; i++) {
      var paire = 'Les basses ' + i + ' et ' + (i + 1), d = e[i] - e[i - 1];
      if (v[i] < v[i - 1]) mal.push('La basse ' + (i + 1) + ' ne peut pas être plus basse que la basse ' + i + '.');
      else if (d < -0.7) attention.push(paire + ' sont peut-être trop proches l\'une de l\'autre : ça peut sonner faux avec la chanson.');
      else if (!JUSTES.some(function (j) { return Math.abs(d - j) <= 0.7; })) attention.push(paire + ' sont peut-être trop loin l\'une de l\'autre : ça peut sonner faux avec la chanson.');
    }
    if (loin < -12.7) attention.push('C\'est trop loin de l\'originale : la basse peut être plus molle.');
    if (haut > 12.7) attention.push('C\'est trop loin de l\'originale : la basse peut sonner moins naturelle.');
    if (loin > -1 && haut < 1 && ecart(n[0], chanson.bons[0]) < -0.7) attention.push('C\'est trop proche de l\'originale : tu n\'entendras presque pas de différence.');
    return { mal: mal, attention: attention, bons: meme ? v : meilleurs(n, v, e[0]), titre: meme ? 'Toutes les basses à ' + virgule(v[0]) + ' Hz' : '' };
  }
  // On garde sa première basse si elle est bonne, et on replace les autres. S'il monte les basses, on propose de monter aussi.
  function meilleurs(n, v, e) {
    var ensemble = function (d) { return n.map(function (x) { return Math.round(10 * x * Math.pow(2, d / 12)) / 10; }); };
    if (e <= 0.3) return e <= -1 && e >= -12.7 ? ensemble(e) : chanson.bons;
    var place = Math.floor(12 * Math.log(120 / n[n.length - 1]) / Math.LN2);     // jusqu'à 120 Hz pour la plus haute
    return place < 1 ? v : ensemble(Math.min(place, 12, e < 1 ? 2 : e));
  }
  function montrerAvis() {
    var a = avis(), l = a.mal.concat(a.attention), bon = !l.length, pareil = a.bons.join() === chanson.vers.join();
    $('rbAvis').className = 'rb-avis ' + (bon ? 'bon' : a.mal.length ? 'mal' : 'moyen');
    var titre = a.titre || 'À écouter avant de garder';
    if (bon) { titre = 'Ça va bien fonctionner'; l = ['Tes Hz vont bien avec la chanson.']; }
    else if (a.mal.length) titre = 'Il y a une erreur dans tes Hz';
    else if (!a.titre) l.push('Si c\'est beau à ton oreille, garde-les.');
    $('rbAvis').innerHTML = '<div><b>' + titre + '</b>' + l.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('') + '</div>' +
      (bon || pareil ? '' : '<button class="pt-b" id="rbBons">Essayer ' + liste(a.bons) + ' Hz</button>');
    if ($('rbBons')) $('rbBons').onclick = function () { chanson.vers = a.bons.slice(); regler(); };
  }
  function regler() {
    travaille = false; essai = null;
    $('rbSous').textContent = chanson.nom;
    corps.innerHTML = '<div class="rb-notes">' + chanson.notes.map(function (n, i) {
      return '<div class="rb-note"><small>Basse ' + (i + 1) + ' · ' + esc(n.note) + '</small><b>' + virgule(n.hz) + ' Hz</b><span>Tu veux avoir quoi ?</span>' +
        '<div class="rb-hz"><button data-i="' + i + '" data-d="-1" aria-label="Moins">−</button><input type="number" inputmode="decimal" min="15" max="120" step="any" data-i="' + i + '" aria-label="Hz voulus pour la basse ' + (i + 1) + '" value="' + chanson.vers[i] + '"><button data-i="' + i + '" data-d="1" aria-label="Plus">+</button></div></div>';
    }).join('') + '</div><div id="rbAvis" aria-live="polite"></div>' +
      '<div class="rb-r"><span>Force des basses</span>' + choix(FORCES.map(function (f) { return [f[0], f[1], f[0] === (force === null ? '' : force)]; }), 'data-g') + '</div>' +
      '<div class="rb-r"><span>Voix au début</span>' + choix(chanson.voix.map(function (v) { return [v.id, v.nom, v.choisie]; }), 'data-v') +
      '<label class="pt-b">Mettre ma voix<input type="file" id="rbVoix" accept="audio/*,video/mp4,.m4a"></label></div>' +
      '<button class="t-gros rb-or" id="rbCreer">Rebasser</button>';
    montrerAvis();
    $('rbCreer').onclick = creer;
    $('rbVoix').onchange = function () {
      if (!this.files[0]) return;
      attendre('Je prépare ta voix…');
      envoyer('/f/rebassed/ma-voix', this.files[0], function (l) { if (l) chanson.voix = l; regler(); });
    };
  }
  corps.addEventListener('click', function (e) {
    var a = e.target.closest('[data-d],[data-g],a[data-v]');
    if (!a || !chanson || essai || travaille) return;
    e.preventDefault();
    if (a.hasAttribute('data-d')) { var i = +a.getAttribute('data-i'); chanson.vers[i] = Math.min(120, rond(chanson.vers[i] + +a.getAttribute('data-d'))); }
    else if (a.hasAttribute('data-g')) force = a.getAttribute('data-g') === '' ? null : +a.getAttribute('data-g');
    else return action('voix', { id: a.getAttribute('data-v') }, function (l) { if (l) { chanson.voix = l; regler(); } });
    regler();
  });
  corps.addEventListener('input', function (e) {
    if (e.target.type !== 'number') return;
    chanson.vers[+e.target.getAttribute('data-i')] = parseFloat(e.target.value.replace(',', '.'));
    montrerAvis();
  });

  // ---- 3. L'essai ----
  function creer() {
    attendre('Je rebasse ta chanson… Ça prend une minute ou deux.');
    action('creer', { id: id, vers: chanson.vers, gain: force }, function (r) {
      if (!r) return regler();
      // « 37 → 29 Hz »
      var hz = r.hz.map(function (x) { return Math.round(x[0]) + ' → ' + Math.round(x[1]) + ' Hz'; }).join(' · ');
      travaille = false; essai = r;
      function lecteur(titre, f) { return '<div class="rb-son"><b>' + titre + '</b><audio controls preload="none" src="/f/rebassed/son?essai=' + r.essai + '&f=' + f + jeton('&') + '"></audio></div>'; }
      $('rbSous').textContent = r.nom;
      corps.innerHTML = lecteur('Le début', 'debut.mp3') + lecteur('Avant', 'avant.mp3') + lecteur('Après, les plus grosses basses', 'apres.mp3') +
        '<p class="rb-p">Basses : ' + hz + '. Écoute sur ton sub : un cell ou une tablette ne joue pas ces basses-là.' + (r.ajout > 0.1 ? ' Le début est plus long de ' + virgule(Math.round(r.ajout * 10) / 10) + ' s, pour que la basse attende la fin de la voix.' : '') + '</p>' +
        (r.peutGarder ? '' : '<p class="rb-p">Pour la garder sur la tour, colle ceci une seule fois dans son Terminal, puis refais l\'essai :<code>sudo chown "$USER" ' + esc(r.dossier) + '</code></p>') +
        '<div class="rb-haut"><button class="pt-b" id="rbChanger">Changer les Hz</button><a class="pt-b" href="/f/rebassed/son?essai=' + r.essai + '&f=chanson.flac' + jeton('&') + '" download>Télécharger</a>' +
        (r.peutGarder ? '<button class="pt-b rb-or" id="rbGarder">Garder dans Rebassed</button>' : '') + '</div>';
      $('rbChanger').onclick = regler;
      if (r.peutGarder) $('rbGarder').onclick = function () {
        var b = this;
        b.disabled = true;
        action('garder', { essai: r.essai }, function (g) {
          if (!g) { b.disabled = false; return; }
          toast('🔊 ' + g.nom + ' est dans Rebassed');
          choisir();
        });
      };
    });
  }

  function fermer() {
    page.style.display = 'none'; $('mqListe').style.display = '';
    var sons = corps.getElementsByTagName('audio');
    for (var i = 0; i < sons.length; i++) sons[i].pause();
    mqOuvrir();
  }
  $('mqRebasser').onclick = function () {
    $('mqListe').style.display = 'none'; page.style.display = '';
    if (!chanson && !travaille) choisir();
  };
  $('rbRetour').onclick = function () { if (travaille || !chanson) fermer(); else if (essai) regler(); else choisir(); };
  api('GET', '/api/rebassed/status', null, function (r) { if (r && r.pret) $('mqRebasser').style.display = ''; });
})();
