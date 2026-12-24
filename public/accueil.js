// Accueil en tuiles : grande tuile, lumière, barre de son, imprimante, Mac mini.
// Se charge après index.html et se sert de ses fonctions et de ses données (api, pr, ir, imp, devices, npInfo…).
(function () {
  function ico(n) { return '<svg class="li"><use href="#i-' + n + '"/></svg>'; }
  function lire(k, defaut) { try { return localStorage.getItem(k) || defaut; } catch (e) { return defaut; } }
  function garder(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* navigation privée : on oublie */ } }
  // On touche à la page seulement quand quelque chose a changé
  var vus = {};
  function mettre(id, html) { if (vus[id] !== html) { vus[id] = html; $(id).innerHTML = html; } }
  function fond(id, url) { if (vus[id + '/f'] !== url) { vus[id + '/f'] = url; $(id).style.backgroundImage = url ? 'url("' + url + '")' : 'none'; } }
  function classe(id, c) { if ($(id).className !== c) $(id).className = c; }
  function interrupteur(id, nom) { return '<a class="ac-sw" id="' + id + '" role="switch" aria-label="' + nom + '"><i></i></a>'; }

  var ONGLETS = { photos: 'Photos', tele: 'Télé', imprimante: 'Imprimante', musique: 'Musique' };
  var onglet = lire('accDepart', 'photos');
  if (!ONGLETS[onglet]) onglet = 'photos';

  $('acc').innerHTML =
    '<header class="a-tete"><div class="at-t"><h2 id="ahSalut"></h2><p id="atSous"></p></div><div class="ah-ong" id="ahOng">' +
      Object.keys(ONGLETS).map(function (k) { return '<a data-o="' + k + '">' + ONGLETS[k] + '</a>'; }).join('') + '</div><b class="serif" id="atHeure"></b></header>' +
    '<section class="ac a-son"><div class="ac-l bouts haut"><div style="min-width:0"><div class="ac-t" id="asNom"></div><div class="ac-s" id="asSous"></div></div><a class="puce" data-ir="Bluetooth">' + ico('bluetooth') + 'Bluetooth</a></div>' +
      '<div class="cadran" id="asCadran"></div>' +
      '<div class="ac-l as-vol"><a class="rond" data-vol="-1" aria-label="Moins fort">' + ico('moins') + '</a><span id="asChanson"></span><a class="rond" data-vol="1" aria-label="Plus fort">' + ico('plus') + '</a></div>' +
      '<div class="ac-l quatre"><a class="creme" data-ir="Marche / Arrêt">' + ico('power') + 'Marche</a><a data-ir="Muet">' + ico('muet') + 'Muet</a><a data-ir="Basses">' + ico('basses') + 'Basses</a><a data-ir="Source">' + ico('tele') + 'Source</a></div></section>' +
    '<section class="ac a-lum"><div class="ac-l bouts haut"><div style="min-width:0"><div class="ac-t">Lumières et prises</div><div class="ac-s" id="alSous"></div></div><a class="puce" id="alTout">Tout voir</a></div><div class="al-liste" id="alListe"></div></section>' +
    '<div class="a-droite"><section class="ah-img" id="ahImg"><canvas id="ahPhotos"></canvas><div id="ahVide"></div><div class="ah-puces" id="ahPuces"></div><div id="ahCarte"></div></section>' +
      '<section class="ac a-imp" id="aImp"><div class="ac-l ai-h"><div class="ai-r" id="aiR"></div><div style="min-width:0;flex:1"><div class="ac-t">Imprimante 3D</div><div class="ac-s" id="aiEtat"></div></div><a class="rond" id="aiCam" aria-label="Voir la caméra">' + ico('video') + '</a></div>' +
      '<div class="ai-l" id="aiL"></div><div class="ac-l trois"><button id="aiPause"></button><button id="aiLum">' + ico('ampoule') + 'Lumière</button><button id="aiStop">' + ico('stop') + 'Arrêter</button></div></section></div>' +
    '<section class="ac a-rac"><div class="ac-l bouts"><div class="ac-t">Raccourcis</div></div><div class="ar-g">' +
      '<div class="ar" id="arMac"><div class="ac-l bouts"><span class="ar-i">' + ico('ordi') + '</span>' + interrupteur('amSw', 'Mac mini') + '</div><b>Mac mini</b><small id="amEtat"></small></div>' +
      '<a class="ar" id="arTele"><span class="ar-i">' + ico('tele') + '</span><b>Télé</b><small id="arTeleS"></small></a>' +
      '<a class="ar" id="arLed"><span class="ar-i">' + ico('led') + '</span><b>Télécommandes</b><small id="arLedS"></small></a>' +
      '<a class="ar" id="arNotif"><span class="ar-i">' + ico('cloche') + '</span><b>Notifications</b><small id="arNotifS"></small></a></div></section>' +
    '<section class="ac a-temp" id="aTemp"><div class="ac-l haut at-h"><div><div class="ac-t">Température de la maison</div><b class="serif" id="atNb"></b></div><div class="at-s" id="atS"></div><span class="puce" id="atMeteo"></span></div><div class="at-g" id="atG"></div></section>';

  // ---- Grande tuile ----
  var photos = [], iPhoto = -1, photoT = 0, photoPrete = false, photoCharge = 0, camUrl = '', camT = 0, camAttend = false;
  // La tuile est très large : on y met une à quatre photos côte à côte, pour les voir presque en entier
  function photoSuivante() {
    if (photos.join() !== veillePhotos.join()) {
      photos = veillePhotos.slice();
      iPhoto = Math.floor(Math.random() * photos.length) - 1;
    }
    var W = $('ahImg').clientWidth, H = $('ahImg').clientHeight;
    if (!photos.length) { photoPrete = false; return; }
    if (!W || Date.now() - photoCharge < 20000) return;
    photoT = photoCharge = Date.now();
    var but = W / H, ims = [], somme = 0, essais = 0, tour = photoCharge;
    function finir() {
      if (tour !== photoCharge) return;
      photoCharge = 0;
      if (ims.length) { dessinerPhotos(ims, somme, W, H); photoPrete = true; if (onglet === 'photos') majHero(); }
    }
    (function prochaine() {
      if (ims.length > 3 || essais >= Math.min(photos.length, 6)) return finir();
      essais++; iPhoto = (iPhoto + 1) % photos.length;
      var im = new Image();
      im.onload = function () {
        var r = im.naturalWidth / im.naturalHeight || 1;
        // Elle déborderait plus qu'elle ne remplirait : on la garde pour la prochaine fois
        if (ims.length && somme + r - but > but - somme) { iPhoto = (iPhoto - 1 + photos.length) % photos.length; return finir(); }
        ims.push({ im: im, r: r }); somme += r;
        if (somme >= but * .9) finir(); else prochaine();
      };
      im.onerror = prochaine;
      im.src = photos[iPhoto];
    })();
  }
  // Une seule image à la taille de la tuile : après, la tablette n'a plus rien à calculer
  function dessinerPhotos(ims, somme, W, H) {
    var c = $('ahPhotos'), d = Math.min(globalThis.devicePixelRatio || 1, 2), x, jeu = 6, k, gauche;
    c.width = Math.round(W * d); c.height = Math.round(H * d);
    x = c.getContext('2d'); x.scale(d, d); x.imageSmoothingQuality = 'high';
    k = Math.min((W - jeu * (ims.length - 1)) / (somme * H), 1.2);   // plus de 1,2 : on couperait trop, on laisse de la place autour
    gauche = (W - somme * H * k - jeu * (ims.length - 1)) / 2;
    if (gauche > 1) {   // autour : les couleurs de la photo, étirées
      var p = document.createElement('canvas'); p.width = p.height = 4;
      p.getContext('2d').drawImage(ims[0].im, 0, 0, 4, 4);
      x.drawImage(p, 0, 0, W, H); x.fillStyle = 'rgba(16,15,22,.45)'; x.fillRect(0, 0, W, H);
    }
    ims.forEach(function (o) {
      var l = o.r * H * k, nw = o.im.naturalWidth, nh = o.im.naturalHeight, sw = nw, sh = nh;
      if (l / H > o.r) sh = nw * H / l; else sw = nh * l / H;
      x.drawImage(o.im, (nw - sw) / 2, (nh - sh) * .35, sw, sh, gauche, 0, l, H);   // on coupe surtout le bas : les visages sont en haut
      gauche += l + jeu;
    });
  }
  function camera() {
    if (camAttend || Date.now() - camT < 3000 || !imp || !imp.connecte) return;
    camAttend = true;
    api('POST', '/api/imprimante/action/camera', {}, function (r) {
      camAttend = false; camT = Date.now();
      camUrl = (r && r.ok && r.result && r.result.image) || '';
      if (onglet === 'imprimante') majHero();
    });
  }
  function puces() {
    if (onglet === 'imprimante') return camUrl ? '<span class="direct">En direct</span>' : '';
    return '';
  }
  // La chanson de l'iPhone, ou null quand rien ne joue
  function chanson() {
    var d = wIphone(true), m = d && d.bluetooth && d.musique;
    if (!m || !m.titre) return null;
    var joue = m.etat === 1, cle = m.titre + '|' + m.ecoule + '|' + m.etat;
    if (chanson.cle !== cle) { chanson.cle = cle; chanson.recu = Date.now(); }
    var ec = (m.ecoule || 0) + (joue ? (Date.now() - chanson.recu) / 1000 * (m.vitesse || 1) : 0);
    return { qui: d.id, m: m, joue: joue, ecoule: m.duree ? Math.min(ec, m.duree) : ec };
  }
  function carte(image, titre, sous, boutons, temps, logo) {
    return '<div class="ah-carte"><div class="ah-poch' + (logo ? ' logo' : '') + '"' + (image ? ' style="background-image:url(&quot;' + esc(image) + '&quot;)"' : '') + '>' + (image ? '' : ico('note')) + '</div>' +
      '<div class="ah-info"><div class="ac-l bouts"><div style="min-width:0"><b>' + esc(titre) + '</b><small>' + esc(sous || '') + '</small></div><div class="ah-cmd">' + boutons + '</div></div>' + temps + '</div></div>';
  }
  function barre(ec, duree) { return '<div class="ah-tps">' + minSec(ec) + '<div><i style="width:' + (duree ? Math.min(100, 100 * ec / duree).toFixed(1) : 0) + '%"></i></div>' + (duree ? minSec(duree) : '') + '</div>'; }
  function carteMusique() {
    var c = chanson();
    if (!c) return '';
    var b = '<a data-m="precedent" aria-label="Précédente">' + ico('precedent') + '</a><a class="pp" data-m="basculer" aria-label="Lecture ou pause">' + ico(c.joue ? 'pause' : 'lecture') + '</a><a data-m="suivant" aria-label="Suivante">' + ico('suivant') + '</a>';
    if (onglet !== 'musique') b = b.replace(/<a data-m="(precedent|suivant)".*?<\/a>/g, '');
    return carte(c.m.image, c.m.titre, c.m.artiste, b, barre(c.ecoule, c.m.duree));
  }
  function carteTele() {
    var r = npInfo && npInfo.r, app = r && !r.erreur ? r.bouton || r.appNom || '' : '';
    if (!app && !(r && r.titre)) return carte('', 'Rien d\'ouvert', 'Touche ici pour la télécommande', '', '');
    var ec = (r.ecoule || 0) + (r.joue ? (Date.now() - npInfo.recu) / 1000 * (r.vitesse || 1) : 0);
    var logo = LOGOS_TV[app] ? '/logos/' + LOGOS_TV[app] + '.svg' : r.appIcone || '';
    var b = '<a class="pp" data-tv="play" aria-label="Lecture ou pause">' + ico(r.joue ? 'pause' : 'lecture') + '</a>';
    return carte(logo, r.titre || app, r.titre ? r.sous || app : r.joue ? 'En lecture' : 'Ouvert', b, r.joue !== undefined && r.duree ? barre(ec, r.duree) : '', true);
  }
  function majHero() {
    mettre('ahSalut', (function () { var h = new Date().getHours(); return h < 5 ? 'Bonne nuit' : h < 12 ? 'Bon matin' : h < 18 ? 'Salut' : 'Bonsoir'; })() + ', Alexy');
    var as = $('ahOng').children;
    for (var i = 0; i < as.length; i++) { var on = as[i].getAttribute('data-o') === onglet ? 'on' : ''; if (as[i].className !== on) as[i].className = on; }
    mettre('ahPuces', puces());
    var d = new Date(); mettre('atHeure', d.getHours() + ':' + two(d.getMinutes()));
    classe('ahImg', 'ah-img' + (onglet === 'musique' ? ' mus' : ''));
    var vide = '', c = '', url = '/images/salon.jpg';
    if (onglet === 'photos') { if (photoPrete) url = ''; c = carteMusique(); }
    if (onglet === 'musique') { c = carteMusique(); url = ''; if (!c) vide = 'Rien ne joue sur l\'iPhone en ce moment'; }
    if (onglet === 'tele') { var r = npInfo && npInfo.r; url = (r && r.image) || ''; c = carteTele(); }
    if (onglet === 'imprimante') { url = camUrl; if (!camUrl) vide = !imp || !imp.configure ? 'Imprimante pas encore branchée' : imp.connecte ? 'La caméra se prépare…' : 'L\'imprimante est éteinte'; }
    $('ahPhotos').style.display = onglet === 'photos' && photoPrete ? 'block' : 'none';
    fond('ahImg', url);
    mettre('ahCarte', c);
    mettre('ahVide', vide ? '<div class="ah-vide">' + vide + '</div>' : '');
  }
  $('ahOng').onclick = function (e) {
    var a = e.target.closest('[data-o]'); if (!a) return;
    onglet = a.getAttribute('data-o'); maj();
  };
  $('ahImg').onclick = function (e) {
    var m = e.target.closest('[data-m]'), t = e.target.closest('[data-tv]'), c = chanson();
    if (t) return press(t.getAttribute('data-tv'));
    if (m) {
      if (!c) return;
      if (m.getAttribute('data-m') === 'basculer') { c.m.ecoule = c.ecoule; c.m.etat = c.joue ? 0 : 1; majHero(); }   // le bouton change tout de suite
      api('POST', '/api/appareils/action/media', { id: c.qui, cmd: m.getAttribute('data-m') }, function (r) { if (!r || !r.ok) toast((r && r.error) || 'Erreur', true); });
      return;
    }
    if (onglet === 'tele' || onglet === 'imprimante') return show(onglet);
    if (onglet === 'musique' || e.target.closest('.ah-carte')) return wOuvrirIphone(wIphone(true), 2);
    photoSuivante();
  };

  // ---- Lumières et prises : une ligne chacune ----
  var prVu = null;
  function ligne(genre, i, j, on, icone, nom, sous, droite) {
    return '<div class="al ' + genre + (on ? ' on' : '') + '" data-i="' + i + '" data-j="' + j + '"><a class="al-b" role="switch" aria-checked="' + on + '" aria-label="' + esc(nom) + '"><span class="al-i">' + icone + '</span>' +
      '<span class="al-n"><b>' + esc(nom) + '</b><small>' + esc(sous) + '</small></span></a>' + droite + '</div>';
  }
  function majLumiere() {
    if (prGlisse) return;   // le doigt est sur une barre : on n'y touche pas
    var k = (pr && pr.kasa) || [], ba = (pr && pr.barres) || [], n = 0, h = '';
    k.forEach(function (x, i) {
      var on = !!(x.on && x.enLigne !== false), v = on ? (x.gradateur ? x.lum || 100 : 100) : 0;
      if (on) n++;
      h += ligne('lum', i, '', on, ico('ampoule'), x.nom, x.enLigne === false ? 'Hors ligne' : x.modele || 'Kasa',
        '<div class="pr-lum ' + (x.gradateur ? 'glisse' : '') + '" data-k="' + i + '"><div class="pr-lum-z"><div class="pr-lum-b"><div style="width:' + v + '%"></div></div></div><b>' + (!on ? 'Éteinte' : x.gradateur ? v + ' %' : 'Allumée') + '</b></div>');
    });
    ba.forEach(function (x, i) {
      x.sorties.forEach(function (o, j) {
        var on = !!(o.on && x.enLigne);
        if (on) n++;
        h += ligne('prise', i, j, on, prType(o.nom, o.code).svg, o.nom, x.enLigne ? 'Prise · ' + x.nom : 'Hors ligne',
          '<div class="pr-lum"><div class="pr-lum-z"><div class="pr-lum-b"><div style="width:' + (on ? 100 : 0) + '%"></div></div></div><b>' + (on ? 'Allumée' : 'Éteinte') + '</b></div>');
      });
    });
    mettre('alSous', h ? prPluriel(n, 'allumée') : 'À connecter');
    if (prVu && prVu.pr === pr && prVu.h === h) return hauteurLignes();
    prVu = { pr: pr, h: h };
    $('alListe').innerHTML = h || '<button class="ac-gros">Connecter une lumière</button>';
    var gs = $('alListe').querySelectorAll('.glisse');
    for (var g = 0; g < gs.length; g++) prSliderLum(gs[g]);
    hauteurLignes();
  }
  // Les lignes se tassent pour toutes entrer dans la tuile ; s'il y en a trop, on n'en coupe jamais une en deux
  function hauteurLignes() {
    var l = $('alListe'), as = l.children, n = as.length, h = l.clientHeight;
    if (!n || !h || COMPACT.matches || !as[0].classList.contains('al')) return;
    var une = Math.floor(h / n >= 46 ? Math.min(66, h / n) : h / Math.floor(h / 50));
    if (as[0].offsetHeight === une) return;
    for (var i = 0; i < n; i++) as[i].style.height = une + 'px';
    l.classList.toggle('serre', une < 56);
  }
  $('alListe').onclick = function (e) {
    if (e.target.closest('.ac-gros')) { show('maison'); return prOuvrir('lumieres'); }
    var l = e.target.closest('.al'); if (!l || e.target.closest('.glisse')) return;
    var i = +l.getAttribute('data-i');
    if (l.classList.contains('lum')) prClicKasa.call({ dataset: { k: i } });
    else { var x = pr.barres[i]; prBasculer(x, x.sorties[+l.getAttribute('data-j')]); }
    majLumiere();
  };
  $('alTout').onclick = function () { show('maison'); $('mPrises').onclick(); };

  // ---- Barre de son : le cadran est le volume de l'iPhone (il joue dans la barre par Bluetooth), le reste passe par la télécommande ----
  var tire = null, volT = 0;
  function telephone() { var d = wIphone(true); return d && d.bluetooth && d.musique && d.musique.volume !== undefined ? d : null; }
  // Arc de 270° ouvert en bas : 0 en bas à gauche, 100 en bas à droite
  function point(v, rayon) { var a = (135 + 270 * v) * Math.PI / 180; return (150 + rayon * Math.cos(a)).toFixed(1) + ' ' + (140 + rayon * Math.sin(a)).toFixed(1); }
  function arc(v, rayon) { return 'M' + point(0, rayon) + 'A' + rayon + ' ' + rayon + ' 0 ' + (v > .667 ? 1 : 0) + ' 1 ' + point(v, rayon); }
  (function () {
    var t = ''; for (var i = 0; i <= 54; i++) t += 'M' + point(i / 54, 92) + 'L' + point(i / 54, i % 9 ? 98 : 102);
    $('asCadran').innerHTML = '<svg viewBox="0 0 300 250"><defs><radialGradient id="asG"><stop stop-color="#d9743c" stop-opacity=".42"/><stop offset="1" stop-color="#d9743c" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="asA" x2="1"><stop stop-color="#cf6b3c"/><stop offset="1" stop-color="#f3a873"/></linearGradient></defs><circle cx="150" cy="140" r="88" fill="url(#asG)"/><path class="piste" d="' + arc(1, 118) + '"/><path class="crans" d="' + t + '"/>' +
      '<path class="plein" id="asArc" stroke="url(#asA)"/><g id="asBout"><circle r="15" fill="#fff"/><circle r="5" fill="#d9743c"/></g><text x="150" y="168" id="asPct"></text><text class="p" x="66" y="244">0</text><text class="p" x="234" y="244">100</text></svg>';
  })();
  var volCible = 0, volAff = -1, volCrans = 0;   // le % choisi, celui qu'on montre, et le cran où on a mis l'iPhone
  function afficherVolume(v) {
    var n = v === null ? 0 : v;
    if (vus.vol !== n) { vus.vol = n; $('asArc').setAttribute('d', n > .005 ? arc(n, 118) : ''); $('asBout').setAttribute('transform', 'translate(' + point(n, 118) + ')'); }
    mettre('asPct', v === null ? '–' : Math.round(v * 100) + '<tspan class="u" dy="-26">%</tspan>');
  }
  function sonnerie() { var l = (ir && ir.telecommandes) || []; for (var i = 0; i < l.length; i++) if (l[i].genre === 'son') return l[i]; return null; }
  function majSon() {
    var t = sonnerie();
    mettre('asNom', t ? esc(t.nom) : 'Barre de son');
    var d = telephone(), c = chanson();
    mettre('asSous', d ? 'Volume de l\'iPhone' : 'iPhone pas connecté');
    mettre('asChanson', c ? '<b>' + esc(c.m.titre) + '</b><small>' + esc(c.m.artiste || '') + '</small>' : '<small>Rien ne joue</small>');
    if (tire) return;
    afficherVolume(d ? volumeVu(d) : null);
  }
  // Le volume à montrer : l'iPhone n'a que 16 crans (environ 6 % chacun), alors on garde le pourcentage choisi
  // tant que l'iPhone est au cran le plus proche. Il bouge sur le cell : on montre le sien.
  function volumeVu(d) {
    if (volAff >= 0 && (Date.now() - volT < 4000 || Math.abs(d.musique.volume - volAff) <= 1 / 16 + .001)) return volAff;
    volAff = -1; return d.musique.volume;
  }
  var volMinuterie = null;
  function envoyerVolume() {
    volMinuterie = null;
    var d = telephone(), but = volCran(volCible), n = but - volCrans; if (!d || !n) return;
    volCrans = but;
    api('POST', '/api/appareils/action/media', { id: d.id, cmd: n > 0 ? 'volPlus' : 'volMoins', n: Math.abs(n) }, function (r) {
      if (!r || !r.ok) { volT = 0; volAff = -1; toast((r && r.error) || 'L\'iPhone ne répond pas', true); majSon(); }
    });
  }
  function reglerVolume(v) {   // 0 à 1, au centième près
    var d = telephone(); if (!d) return;
    if (Date.now() - volT > 4000) volCrans = volCran(d.musique.volume);
    volAff = volCible = Math.round(Math.max(0, Math.min(1, v)) * 100) / 100; volT = Date.now();
    afficherVolume(volAff);
    if (!volMinuterie) volMinuterie = setTimeout(envoyerVolume, 150);   // le son suit le doigt
  }
  function sansTelephone() { toast('Mets de la musique sur ton iPhone pour régler le volume', true); }
  // Où est le doigt sur l'arc (0 à 1) ; dans l'ouverture du bas, on prend le bout le plus proche
  function ecart(e) {
    var p = e.touches ? e.touches[0] : e, r = $('asCadran').firstChild.getBoundingClientRect(), k = 300 / r.width;
    return { x: (p.clientX - r.left) * k - 150, y: (p.clientY - r.top) * k - 140 };
  }
  function angle(e) {
    var p = ecart(e), a = (Math.atan2(p.y, p.x) * 180 / Math.PI + 225) % 360;
    return a > 315 ? 0 : a > 270 ? 1 : a / 270;
  }
  function tourne(e) {
    if (!tire) return;
    e.preventDefault();
    var v = angle(e);
    if (Math.abs(v - tire.v) > .5) v = tire.v > .5 ? 1 : 0;   // on ne saute pas de 100 à 0 en passant par le bas
    tire.v = v;
    reglerVolume(v);
  }
  function lache() {
    document.removeEventListener('touchmove', tourne); document.removeEventListener('mousemove', tourne);
    document.removeEventListener('touchend', lache); document.removeEventListener('touchcancel', lache); document.removeEventListener('mouseup', lache);
    tire = null; majSon();
  }
  function prend(e) {
    var d = telephone(); if (!d) return sansTelephone();
    var p = ecart(e), loin = Math.sqrt(p.x * p.x + p.y * p.y);
    tire = { v: volumeVu(d) };
    document.addEventListener('touchmove', tourne, { passive: false }); document.addEventListener('mousemove', tourne);
    document.addEventListener('touchend', lache); document.addEventListener('touchcancel', lache); document.addEventListener('mouseup', lache);
    if (e.cancelable) e.preventDefault();
    if (loin > 80) { tire.v = angle(e); tourne(e); }   // au centre, on attend que le doigt bouge
  }
  $('asCadran').addEventListener('touchstart', prend, { passive: false });
  $('asCadran').addEventListener('mousedown', prend);
  function envoyerIr(nom, el) {
    var t = sonnerie(), b = t && t.boutons.filter(function (x) { return x.nom === nom; })[0];
    if (!b || !b.appris) {
      toast(!t ? 'Ajoute d\'abord ta barre de son ici' : 'Le bouton « ' + nom + ' » reste à apprendre ici', true);
      show('maison'); return irOuvrir('tel');
    }
    el.classList.add('envoi');
    api('POST', '/api/infrarouge/action/envoyer', { tel: t.id, bouton: b.id }, function (r) {
      setTimeout(function () { el.classList.remove('envoi'); }, 150);
      if (!r || !r.ok) toast((r && r.error) || 'Le RM4 ne répond pas', true);
    });
  }
  document.querySelector('.a-son').onclick = function (e) {
    var i = e.target.closest('[data-ir]');
    if (i) return envoyerIr(i.getAttribute('data-ir'), i);
  };

  Array.prototype.forEach.call(document.querySelectorAll('.a-son [data-vol]'), function (b) {
    maintenir(b, function () { var d = telephone(); if (d) reglerVolume(volumeVu(d) + Number(b.getAttribute('data-vol')) / 100); else sansTelephone(); });
  });

  // ---- Imprimante ----
  function rangee(nom, valeur) { return '<div class="ac-l bouts"><span>' + nom + '</span><b>' + valeur + '</b></div>'; }
  function chaleur(v, cible) { return v === undefined ? '–' : Math.round(v) + '°' + (cible > 0 ? ' / ' + Math.round(cible) + '°' : ''); }
  function majImprimante() {
    var r = imp, ok = r && r.configure && r.connecte, en = ok && (r.etat === 'RUNNING' || r.etat === 'PAUSE' || r.etat === 'PREPARE'), e, pc = 0, m = en && r.restant > 0 ? r.restant : 0;
    if (!r || !r.configure) e = 'À brancher';
    else if (!r.connecte) e = 'Éteinte';
    else { e = IMP_ETATS[r.etat] || 'Prête'; pc = en ? r.pourcent || 0 : r.etat === 'FINISH' ? 100 : 0; }
    if (m) e = (r.etat === 'PAUSE' ? 'En pause' : 'Reste') + ' ' + (m >= 60 ? Math.floor(m / 60) + ' h ' + two(m % 60) : m + ' min');
    mettre('aiEtat', esc(e));
    classe('aImp', 'ac a-imp' + (en ? ' encours' : ''));
    mettre('aiR', '<svg viewBox="0 0 60 60"><circle cx="30" cy="30" r="26"/>' + (pc ? '<circle class="fait" cx="30" cy="30" r="26" stroke-dasharray="' + (163.4 * pc / 100).toFixed(1) + ' 200"/>' : '') + '</svg><b>' + (pc ? pc + '<i>%</i>' : ico('imp')) + '</b>');
    mettre('aiL', rangee('Buse', ok ? chaleur(r.buse, r.buseCible) : '–') + rangee('Plateau', ok ? chaleur(r.plateau, r.plateauCible) : '–') + rangee('Couche', en && r.couches ? (r.couche || 0) + ' / ' + r.couches : '–'));
    var pause = r && r.etat === 'PAUSE';
    mettre('aiPause', ico(pause ? 'lecture' : 'pause') + (pause ? 'Reprendre' : 'Pause'));
    $('aiPause').disabled = $('aiStop').disabled = !en;
    $('aiLum').disabled = !ok;
    classe('aiLum', ok && r.lumiere ? 'on' : '');
  }
  // Les mêmes gestes que sur la page Imprimante (avec la même question avant d'arrêter)
  $('aiPause').onclick = function () { $('impPause').onclick(); };
  $('aiStop').onclick = function () { $('impStop').onclick(); };
  $('aiLum').onclick = function () { $('impLum').onclick(); };
  $('aiL').onclick = $('aiR').onclick = function () { show('imprimante'); };
  $('aiCam').onclick = function () { onglet = 'imprimante'; maj(); $('v-accueil').scrollTop = 0; };

  // ---- Mac mini ----
  function etatMac(d) { var e = d.alim || (d.bluetooth ? 'allume' : 'eteint'); return e === 'allume' && Date.now() - alimAttente < 4000 ? 'arret' : e; }
  function majMac() {
    var d = wAppareil('macmini'), e = d ? etatMac(d) : '', on = e === 'allume', t = d && d.stats;
    mettre('amEtat', !d ? 'Pas encore relié' : on && t && t.cpu !== undefined ? 'Processeur ' + Math.round(t.cpu) + ' %' : on ? 'En marche' : e === 'arret' ? 'Arrêt en cours…' : 'Éteint');
    classe('amSw', 'ac-sw' + (on ? ' on' : ''));
    $('amSw').setAttribute('aria-checked', on);
    classe('arMac', 'ar' + (on ? ' on' : ''));
  }
  $('amSw').onclick = function (ev) {
    ev.stopPropagation();
    var d = wAppareil('macmini'), e = d && etatMac(d);
    if (!d) return toast('Le Mac mini n\'est pas encore relié', true);
    if (e === 'allume') return macEteindre(d);
    toast(e === 'arret' ? 'Il est en train de s\'éteindre' : 'Rallume-le avec son bouton');
  };
  $('arMac').onclick = function () { var d = wAppareil('macmini'); if (d) { devSel = d.id; garder('appareil', d.id); renderDevices(); } show('appareils'); };

  // ---- Autres raccourcis ----
  function majRaccourcis() {
    var r = npInfo && npInfo.r, app = r && !r.erreur ? r.titre || r.bouton || r.appNom || '' : '', n = (ir && ir.telecommandes || []).length, p = wIphone();
    mettre('arTeleS', esc(app || 'Manette et applis'));
    classe('arTele', 'ar' + (app && r.joue ? ' on' : ''));
    mettre('arLedS', n ? esc(ir.telecommandes.map(function (t) { return t.nom; }).join(', ')) : 'À ajouter');
    var l = (p && p.notifs) || [], neuves = l.filter(function (x) { return x.nonLu; }).length;
    mettre('arNotifS', neuves ? prPluriel(neuves, 'nouvelle') : l.length ? 'Rien de nouveau' : 'Aucune');
    classe('arNotif', 'ar' + (neuves ? ' on' : ''));
  }
  $('arTele').onclick = function () { show('tele'); };
  $('arLed').onclick = function () { show('maison'); irOuvrir('tel'); };
  $('arNotif').onclick = function () { wOuvrirIphone(wIphone(), 0); };

  // ---- Température : une barre par heure, les 24 dernières heures ----
  function majTemp() {
    var e = ir && ir.etat, ok = e && e.temp !== null && e.temp !== undefined, hist = (ir && ir.hist) || [], M = METEO && METEO.temp !== undefined ? METEO : null;
    mettre('atNb', ok ? irNb(e.temp, 1) + '<i>°C</i>' : '–');
    mettre('atMeteo', M ? ico(iconeMeteo(M.icone || '')) + 'Dehors ' + String(M.temp).replace(/\s*°C?$/, '').replace('-', '−') + ' °C' + (M.description ? '<small>' + esc(M.description) + '</small>' : '') : '');
    var H = 3600e3, cette = Math.floor(Date.now() / H), sac = {}, i, k, v = [], bas = 99, haut = -99;
    hist.forEach(function (x) { k = Math.floor(x[0] / H); (sac[k] = sac[k] || []).push(x[1]); bas = Math.min(bas, x[1]); haut = Math.max(haut, x[1]); });
    for (i = 23; i >= 0; i--) { var l = sac[cette - i]; v.push(l ? l.reduce(function (a, b) { return a + b; }, 0) / l.length : null); }
    if (v[23] === null && ok) v[23] = e.temp;
    mettre('atS', (ok ? '<span>Humidité<b>' + Math.round(e.hum) + ' %</b></span>' : '') + (haut > -99 ? '<span>Plus bas<b>' + irNb(bas, 1) + '°</b></span><span>Plus haut<b>' + irNb(haut, 1) + '°</b></span>' : ''));
    if (haut === -99) return mettre('atG', '<p>' + (ok ? 'Le graphique se remplit tout seul, une mesure aux 10 minutes.' : 'Touche ici pour connecter le capteur de température.') + '</p>');
    var mn = Math.min(bas, v[23] === null ? 99 : v[23]) - 1, mx = Math.max(haut, v[23] === null ? -99 : v[23]);
    mettre('atG', v.map(function (t, j) {
      var h = new Date((cette - 23 + j) * H).getHours();
      return '<div class="' + (j === 23 ? 'la' : j > 20 ? 'chaud' : '') + '">' + (j === 23 ? '<em>Maintenant</em>' : '') + '<i style="height:calc((100% - 20px) * ' + (t === null ? 0 : (.08 + .92 * (t - mn) / (mx - mn)).toFixed(2)) + ')"></i><span>' + (h % 3 ? '' : two(h)) + '</span></div>';
    }).join(''));
  }
  $('aTemp').onclick = function () { show('maison'); irOuvrir('temp'); };
  function majTete() {
    var p = [], c = chanson();
    if (c && c.joue) p.push(c.m.titre + ' joue sur l\'iPhone');
    if (imp && imp.connecte && imp.etat === 'RUNNING') p.push('impression à ' + (imp.pourcent || 0) + ' %');
    if (METEO && METEO.description) p.push(String(METEO.description).toLowerCase() + ' dehors');
    var t = p.join(' · ') || 'Tout est calme à la maison';
    mettre('atSous', esc(t.charAt(0).toUpperCase() + t.slice(1)));
  }

  // ---- Menu : cloche et micro ----
  $('navCloche').onclick = function () { wOuvrirIphone(wIphone(), 0); };
  $('navMic').onclick = function () { $('pablo').className = 'sheet show'; };
  $('pabloX').onclick = function () { $('pablo').className = 'sheet'; };
  $('pablo').onclick = function (e) { if (e.target === this) this.className = 'sheet'; };
  function direPablo(t) {
    if (!t) return;
    $('pablo').className = 'sheet'; $('pabloT').value = '';
    api('POST', '/api/voix/action/essai', { texte: t, source: VX.source }, function (r) { if (!r || !r.ok) toast((r && r.error) || 'Pablo ne répond pas', true); });
  }
  $('pabloOk').onclick = function () { direPablo($('pabloT').value.trim()); };
  $('pabloT').onkeydown = function (e) { if (e.keyCode === 13) direPablo(this.value.trim()); };
  $('pabloEx').onclick = function (e) { if (e.target.tagName === 'BUTTON') direPablo(e.target.textContent); };

  // ---- Réglages > Accueil ----
  function reglage() { var as = $('accDepart').children, v = lire('accDepart', 'photos'); for (var i = 0; i < as.length; i++) as[i].className = as[i].getAttribute('data-v') === v ? 'on' : ''; }
  $('accDepart').onclick = function (e) { var a = e.target.closest('[data-v]'); if (!a) return; onglet = a.getAttribute('data-v'); garder('accDepart', onglet); reglage(); maj(); };
  reglage();

  function visible() { return $('v-accueil').className.indexOf('on') > -1 && !veilleOn && !noirOn && !document.hidden; }
  function maj() {
    var tele = onglet === 'tele' && visible();
    if (tele !== npAccueil) { npAccueil = tele; if (tele) npCharger(); }
    if (onglet === 'photos' && Date.now() - photoT > (photoPrete ? VEILLE_PHOTO : 5000)) photoSuivante();
    if (onglet === 'imprimante') camera();
    majTete(); majHero(); majLumiere(); majSon(); majImprimante(); majMac(); majRaccourcis(); majTemp();
  }
  setInterval(function () {
    var d = wIphone();
    classe('navPt', d && (d.notifs || []).some(function (n) { return n.nonLu; }) ? 'on' : '');
    if (visible()) maj(); else npAccueil = false;
  }, 1000);
  maj();
  globalThis.accueilMaj = function () { if (visible()) maj(); };   // appelée dès que l'iPhone envoie du nouveau
})();
