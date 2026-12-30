// Machine à rebasser (dans la page Musique) : choisir une chanson, voir ses Hz, choisir les siens, écouter, puis garder.
(function () {
  var page = $('mqMachine'), corps = $('rbCorps'), id = '', chanson = null, essai = null, tour = 0, force = 3, travaille = false;
  var FORCES = [[0, 'Pareil'], [3, 'Fort'], [6, 'Très fort']];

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
      chanson.vers = r.notes.map(function (n) { return n.hz; });
      toutes(-5);
      regler();
    });
  }

  // ---- 2. Les Hz ----
  function rond(v) { return Math.max(15, Math.round(v)); }
  // Toutes les notes descendent du même nombre de demi-tons : la basse reste dans le ton de la chanson
  function toutes(demiTons) { chanson.vers = chanson.notes.map(function (n) { return rond(n.hz * Math.pow(2, demiTons / 12)); }); }
  function choix(l, attribut) { return '<div class="rg-seg">' + l.map(function (x) { return '<a ' + attribut + '="' + esc(x[0]) + '"' + (x[2] ? ' class="on"' : '') + '>' + esc(x[1]) + '</a>'; }).join('') + '</div>'; }
  function virgule(v) { return String(v).replace('.', ','); }
  function regler() {
    travaille = false; essai = null;
    $('rbSous').textContent = chanson.nom;
    corps.innerHTML = '<div class="rb-notes">' + chanson.notes.map(function (n, i) {
      return '<div class="rb-note"><small>Basse ' + (i + 1) + ' · ' + esc(n.note) + '</small><b>' + virgule(n.hz) + ' Hz</b><span>Tu veux avoir quoi ?</span>' +
        '<div class="rb-hz"><button data-i="' + i + '" data-d="-1" aria-label="Moins">−</button><input type="number" inputmode="decimal" min="15" max="120" step="1" data-i="' + i + '" aria-label="Hz voulus pour la basse ' + (i + 1) + '" value="' + chanson.vers[i] + '"><button data-i="' + i + '" data-d="1" aria-label="Plus">+</button></div></div>';
    }).join('') + '</div>' +
      '<div class="rb-r"><span>Vite fait</span>' + choix([[-5, 'Dans le ton, plus bas'], [-12, 'Une octave plus bas'], [0, 'Comme l\'originale']], 'data-t') + '</div>' +
      '<div class="rb-r"><span>Force des basses</span>' + choix(FORCES.map(function (f) { return [f[0], f[1], f[0] === force]; }), 'data-g') + '</div>' +
      '<div class="rb-r"><span>Voix au début</span>' + choix(chanson.voix.map(function (v) { return [v.id, v.nom, v.choisie]; }), 'data-v') +
      '<label class="pt-b">Mettre ma voix<input type="file" id="rbVoix" accept="audio/*,video/mp4,.m4a"></label></div>' +
      '<button class="t-gros rb-or" id="rbCreer">Rebasser</button>';
    $('rbCreer').onclick = creer;
    $('rbVoix').onchange = function () {
      if (!this.files[0]) return;
      attendre('Je prépare ta voix…');
      envoyer('/f/rebassed/ma-voix', this.files[0], function (l) { if (l) chanson.voix = l; regler(); });
    };
  }
  corps.addEventListener('click', function (e) {
    var a = e.target.closest('[data-d],[data-t],[data-g],a[data-v]');
    if (!a || !chanson || essai || travaille) return;
    e.preventDefault();
    if (a.hasAttribute('data-d')) { var i = +a.getAttribute('data-i'); chanson.vers[i] = Math.min(120, rond(chanson.vers[i] + +a.getAttribute('data-d'))); }
    else if (a.hasAttribute('data-t')) toutes(+a.getAttribute('data-t'));
    else if (a.hasAttribute('data-g')) force = +a.getAttribute('data-g');
    else return action('voix', { id: a.getAttribute('data-v') }, function (l) { if (l) { chanson.voix = l; regler(); } });
    regler();
  });
  corps.addEventListener('change', function (e) {
    if (e.target.type === 'number') chanson.vers[+e.target.getAttribute('data-i')] = parseFloat(e.target.value.replace(',', '.'));
  });

  // ---- 3. L'essai ----
  function creer() {
    attendre('Je rebasse ta chanson… Ça prend environ une minute.');
    action('creer', { id: id, vers: chanson.vers, gain: force }, function (r) {
      if (!r) return regler();
      travaille = false; essai = r;
      function lecteur(titre, f) { return '<div class="rb-son"><b>' + titre + '</b><audio controls preload="none" src="/f/rebassed/son?essai=' + r.essai + '&f=' + f + jeton('&') + '"></audio></div>'; }
      $('rbSous').textContent = r.nom;
      corps.innerHTML = lecteur('Le début', 'debut.mp3') + lecteur('Avant', 'avant.mp3') + lecteur('Après, les plus grosses basses', 'apres.mp3') +
        '<p class="rb-p">Écoute sur ton sub : un cell ou une tablette ne joue pas ces basses-là.' + (r.ajout > 0.1 ? ' Le début est plus long de ' + virgule(Math.round(r.ajout * 10) / 10) + ' s, pour que la basse attende la fin de la voix.' : '') + '</p>' +
        (r.peutGarder ? '' : '<p class="rb-p">Pour la garder sur la tour, colle ceci une seule fois dans son Terminal, puis refais l\'essai :<code>sudo chown "$USER" ' + esc(r.dossier) + '</code></p>') +
        '<div class="rb-haut"><button class="pt-b" id="rbChanger">Changer les Hz</button><a class="pt-b" href="/f/rebassed/son?essai=' + r.essai + '&f=chanson.flac' + jeton('&') + '" download>Télécharger</a>' +
        (r.peutGarder ? '<button class="pt-b rb-or" id="rbGarder">Garder dans Rebassed</button>' : '') + '</div>';
      $('rbChanger').onclick = regler;
      if (r.peutGarder) $('rbGarder').onclick = function () {
        var b = this;
        b.disabled = true;
        action('garder', { essai: r.essai }, function (g) {
          if (!g) { b.disabled = false; return; }
          toast(g.jellyfin ? '🔊 Gardée dans Rebassed ! Jellyfin la montrera dans une minute ou deux.' : '🔊 Gardée dans Rebassed. Jellyfin ne m\'a pas répondu : lance une analyse de ta musique dans Jellyfin.');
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
