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
    '<section class="ac a-hero"><div class="ac-l bouts"><h2 id="ahSalut"></h2><div class="ah-ong" id="ahOng">' +
      Object.keys(ONGLETS).map(function (k) { return '<a data-o="' + k + '">' + ONGLETS[k] + '</a>'; }).join('') + '</div></div>' +
      '<div class="ah-img" id="ahImg"><div id="ahVide"></div><div class="ah-puces" id="ahPuces"></div><div id="ahCarte"></div></div></section>' +
    '<section class="ac a-lum"><img class="im" id="alImg" src="/images/lampes.png" alt=""><div class="ac-l bouts haut"><div id="alNom"></div>' + interrupteur('alSw', 'Lumière') + '</div><div class="bas" id="alBas"></div></section>' +
    '<section class="ac mauve a-son"><div class="ac-l bouts"><div class="ac-l" style="min-width:0"><span class="rond" style="width:38px;height:38px;margin-right:12px">' + ico('hp') + '</span><div class="ac-t" id="asNom"></div></div>' +
      '<a class="rond plein" data-ir="Marche / Arrêt" aria-label="Allumer ou éteindre la barre de son">' + ico('power') + '</a></div>' +
      '<div class="ac-l bouts"><a class="rond" data-vol="-1" aria-label="Moins fort">' + ico('moins') + '</a><div class="cadran" id="asCadran"></div><a class="rond" data-vol="1" aria-label="Plus fort">' + ico('plus') + '</a></div>' +
      '<div class="ac-l duo"><a data-ir="Muet">' + ico('muet') + 'Muet</a><a data-ir="Basses">' + ico('basses') + 'Basses</a></div><div class="trait"></div>' +
      '<div class="ac-l bouts cinq"><a data-ir="Source"><span class="rond">' + ico('tele') + '</span>Source</a><a data-ir="Bluetooth"><span class="rond">' + ico('bluetooth') + '</span>Bluetooth</a>' +
      '<a data-va="led"><span class="rond">' + ico('led') + '</span>LED</a><a data-va="prises"><span class="rond">' + ico('prise') + '</span>Prises</a><a data-va="tel"><span class="rond">' + ico('manette') + '</span>Plus</a></div></section>' +
    '<div class="a-droite"><section class="ac mauve a-imp"><img class="im" src="/images/imprimante.png" alt=""><div class="ac-l bouts"><div class="ac-t">Imprimante 3D</div><a class="rond plein" id="aiCam" aria-label="Voir la caméra">' + ico('video') + '</a></div>' +
      '<div class="cad" id="aiCad"></div><div class="ac-l trois"><button id="aiPause"></button><button id="aiLum">' + ico('ampoule') + 'Lumière</button><button id="aiStop">' + ico('stop') + 'Arrêter</button></div></section>' +
      '<section class="ac mauve a-mac"><img class="im" id="amImg" src="/images/macmini.png" alt=""><div class="ac-l bouts"><div><div class="ac-t">Mac mini</div><div class="ac-s" id="amEtat"></div></div>' + interrupteur('amSw', 'Mac mini') + '</div><div id="amCo"></div></section></div>';

  // ---- Grande tuile ----
  var photos = [], iPhoto = -1, photoT = 0, photoUrl = '', camUrl = '', camT = 0, camAttend = false;
  function photoSuivante() {
    photoT = Date.now();
    if (photos.join() !== veillePhotos.join()) {
      photos = veillePhotos.slice();
      iPhoto = Math.floor(Math.random() * photos.length) - 1;
    }
    if (!photos.length) { photoUrl = ''; return; }
    iPhoto = (iPhoto + 1) % photos.length;
    var im = new Image(), url = photos[iPhoto];
    im.onload = function () { photoUrl = url; if (onglet === 'photos') majHero(); };
    im.src = url;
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
    var d = new Date(), h = '<span>' + ico('horloge') + d.getHours() + ':' + two(d.getMinutes()) + '</span>', e = ir && ir.etat;
    if (e && e.temp !== null && e.temp !== undefined) h += '<span>' + ico('temp') + Math.round(e.temp) + ' °C</span><span>' + ico('goutte') + Math.round(e.hum) + ' %</span>';
    if (METEO && METEO.temp !== undefined) h += '<span>' + ico(iconeMeteo(METEO.icone || '')) + String(METEO.temp).replace(/\s*°C?$/, '') + ' °C</span>';
    return h;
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
    if (onglet !== 'musique') b = b.replace(/^<a data-m="precedent".*?<\/a>/, '');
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
    mettre('ahSalut', (function () { var h = new Date().getHours(); return h < 5 ? 'Bonne nuit' : h < 12 ? 'Bon matin' : h < 18 ? 'Salut' : 'Bonsoir'; })() + ' Alexy !');
    var as = $('ahOng').children;
    for (var i = 0; i < as.length; i++) { var on = as[i].getAttribute('data-o') === onglet ? 'on' : ''; if (as[i].className !== on) as[i].className = on; }
    mettre('ahPuces', puces());
    classe('ahImg', 'ah-img' + (onglet === 'musique' ? ' mus' : ''));
    var vide = '', c = '', url = '/images/salon.jpg';
    if (onglet === 'photos') { if (photoUrl) url = photoUrl; c = carteMusique(); }
    if (onglet === 'musique') { c = carteMusique(); url = ''; if (!c) vide = 'Rien ne joue sur l\'iPhone en ce moment'; }
    if (onglet === 'tele') { var r = npInfo && npInfo.r; url = (r && r.image) || ''; c = carteTele(); }
    if (onglet === 'imprimante') { url = camUrl; if (!camUrl) vide = !imp || !imp.configure ? 'Imprimante pas encore branchée' : imp.connecte ? 'La caméra se prépare…' : 'L\'imprimante est éteinte'; }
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

  // ---- Lumière ----
  var choix = lire('accLumiere', ''), prVu = null;
  function lumiere() {
    var k = (pr && pr.kasa) || [], i;
    for (i = 0; i < k.length; i++) if (String(k[i].id) === choix) return i;
    for (i = 0; i < k.length; i++) if (k[i].gradateur) return i;
    return k.length ? 0 : -1;
  }
  function majLumiere() {
    var i = lumiere(), x = i < 0 ? null : pr.kasa[i], k = (pr && pr.kasa) || [];
    var on = !!(x && x.on && x.enLigne !== false);
    mettre('alNom', '<div class="ac-t">Lumière</div><div class="ac-s">' + (x ? esc(x.nom) + (x.enLigne === false ? ' · hors ligne' : '') : 'À connecter') + '</div>' +
      (k.length > 1 ? '<div class="choix">' + k.map(function (y, j) { return '<a data-l="' + j + '" class="' + (j === i ? 'on' : '') + '" aria-label="' + esc(y.nom) + '"></a>'; }).join('') + '</div>' : ''));
    classe('alSw', 'ac-sw' + (on ? ' on' : ''));
    $('alSw').setAttribute('aria-checked', on);
    classe('alImg', 'im' + (on ? '' : ' off'));
    if (prGlisse) return;   // le doigt est sur la barre : on n'y touche pas
    var cle = x ? [x.id, x.on, x.lum, x.gradateur, x.enLigne].join() : '';
    if (prVu && prVu.x === x && prVu.cle === cle) return;
    prVu = { x: x, cle: cle };
    if (!x || !x.gradateur) {
      $('alBas').innerHTML = '<button class="ac-gros">' + (!x ? 'Connecter une lumière' : on ? 'Éteindre' : 'Allumer') + '</button>';
      $('alBas').firstChild.onclick = x ? basculerLumiere : function () { show('maison'); prOuvrir('lumieres'); };
      return;
    }
    $('alBas').innerHTML = '<div class="pr-lum" data-k="' + i + '"><div class="pr-lum-z"><div class="pr-lum-b"><div style="width:' + (x.on ? x.lum || 100 : 0) + '%">' + ico('ampoule') + '<s></s></div></div></div><b>' + (x.on ? (x.lum || 100) + ' %' : 'Éteinte') + '</b></div>';
    prSliderLum($('alBas').firstChild);
  }
  function basculerLumiere() {
    var i = lumiere(); if (i < 0) { show('maison'); return prOuvrir('lumieres'); }
    prClicKasa.call({ dataset: { k: i } }); majLumiere();
  }
  $('alSw').onclick = basculerLumiere;
  $('alNom').onclick = function (e) {
    var a = e.target.closest('[data-l]');
    if (a) { choix = String(pr.kasa[+a.getAttribute('data-l')].id); garder('accLumiere', choix); return majLumiere(); }
    show('maison'); prOuvrir('lumieres');
  };

  // ---- Barre de son : le cadran est le volume de l'iPhone (il joue dans la barre par Bluetooth), le reste passe par la télécommande ----
  var CRANS = 16, tire = null, volT = 0;
  function telephone() { var d = wIphone(true); return d && d.bluetooth && d.musique && d.musique.volume !== undefined ? d : null; }
  function trait(i) {
    var a = (i * 9 + 4.5 + 90) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return '<path d="M' + (100 + 68 * c).toFixed(1) + ' ' + (100 + 68 * s).toFixed(1) + 'L' + (100 + 83 * c).toFixed(1) + ' ' + (100 + 83 * s).toFixed(1) + '"/>';
  }
  (function () {
    var t = ''; for (var i = 0; i < 40; i++) t += trait(i);
    $('asCadran').innerHTML = '<svg viewBox="10 10 180 180"><defs><linearGradient id="asG" x2="0" y2="1"><stop stop-color="#7f709f"/><stop offset="1" stop-color="#4a3f6c"/></linearGradient></defs>' + t +
      '<circle cx="100" cy="100" r="52" fill="url(#asG)"/><text x="100" y="104" id="asPct"></text><text class="p" x="100" y="124">iPhone</text></svg>';
  })();
  var traits = $('asCadran').getElementsByTagName('path'), volCible = 0;
  function afficherVolume(v) {
    var n = v === null ? 0 : Math.round(v * 40);
    for (var i = 0; i < 40; i++) { var c = i < n ? 'on' : ''; if ((traits[i].getAttribute('class') || '') !== c) traits[i].setAttribute('class', c); }
    mettre('asPct', v === null ? '–' : Math.round(v * 100) + ' %');
  }
  function sonnerie() { var l = (ir && ir.telecommandes) || []; for (var i = 0; i < l.length; i++) if (l[i].genre === 'son') return l[i]; return null; }
  function majSon() {
    var t = sonnerie();
    mettre('asNom', t ? esc(t.nom) : 'Barre de son');
    if (tire) return;
    var d = telephone();
    afficherVolume(!d ? null : Date.now() - volT < 4000 ? volCible : d.musique.volume);
  }
  // L'iPhone ne connaît que « plus fort » et « moins fort » : on envoie le nombre de crans à faire
  function reglerVolume(crans) {
    var d = telephone(); if (!d) return;
    var avant = Math.round((Date.now() - volT < 4000 ? volCible : d.musique.volume) * CRANS), n = Math.max(0, Math.min(CRANS, crans)) - avant;
    if (!n) return majSon();
    volCible = (avant + n) / CRANS; volT = Date.now(); majSon();
    api('POST', '/api/appareils/action/media', { id: d.id, cmd: n > 0 ? 'volPlus' : 'volMoins', n: Math.abs(n) }, function (r) {
      if (!r || !r.ok) { volT = 0; toast((r && r.error) || 'L\'iPhone ne répond pas', true); majSon(); }
    });
  }
  function sansTelephone() { toast('Mets de la musique sur ton iPhone pour régler le volume', true); }
  // On tourne autour du cadran : le bas, c'est 0 (à gauche) et 100 % (à droite)
  function angle(e) {
    var p = e.touches ? e.touches[0] : e, r = $('asCadran').getBoundingClientRect();
    var x = p.clientX - r.left - r.width / 2, y = p.clientY - r.top - r.height / 2;
    return ((Math.atan2(y, x) * 180 / Math.PI + 270) % 360) / 360;
  }
  function tourne(e) {
    if (!tire) return;
    e.preventDefault();
    var v = angle(e);
    if (Math.abs(v - tire.v) > .5) v = tire.v > .5 ? 1 : 0;   // on ne saute pas de 100 à 0 en passant par le bas
    tire.v = Math.round(v * CRANS) / CRANS; tire.bouge = true;
    afficherVolume(tire.v);
  }
  function lache() {
    document.removeEventListener('touchmove', tourne); document.removeEventListener('mousemove', tourne);
    document.removeEventListener('touchend', lache); document.removeEventListener('touchcancel', lache); document.removeEventListener('mouseup', lache);
    var t = tire; tire = null;
    if (t && t.bouge) reglerVolume(Math.round(t.v * CRANS)); else majSon();
  }
  function prend(e) {
    var d = telephone(); if (!d) return sansTelephone();
    var r = $('asCadran').getBoundingClientRect(), p = e.touches ? e.touches[0] : e;
    var loin = Math.sqrt(Math.pow(p.clientX - r.left - r.width / 2, 2) + Math.pow(p.clientY - r.top - r.height / 2, 2)) / r.width;
    tire = { v: Date.now() - volT < 4000 ? volCible : d.musique.volume, bouge: false };
    document.addEventListener('touchmove', tourne, { passive: false }); document.addEventListener('mousemove', tourne);
    document.addEventListener('touchend', lache); document.addEventListener('touchcancel', lache); document.addEventListener('mouseup', lache);
    if (e.cancelable) e.preventDefault();
    if (loin > .3) { tire.v = angle(e); tourne(e); }   // au centre, on attend que le doigt bouge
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
    var i = e.target.closest('[data-ir]'), v = e.target.closest('[data-vol]'), a = e.target.closest('[data-va]');
    if (i) return envoyerIr(i.getAttribute('data-ir'), i);
    if (v) { var d = telephone(); return d ? reglerVolume(Math.round((Date.now() - volT < 4000 ? volCible : d.musique.volume) * CRANS) + Number(v.getAttribute('data-vol'))) : sansTelephone(); }
    if (a) { show('maison'); if (a.getAttribute('data-va') === 'prises') $('mPrises').onclick(); else irOuvrir('tel'); }
  };

  // ---- Imprimante ----
  function cadran(pc, haut, gros, bas) {
    var R = 88, a = Math.PI / 2 + 2 * Math.PI * Math.min(pc, 99.9) / 100, x = (130 + R * Math.cos(a)).toFixed(1), y = (115 + R * Math.sin(a)).toFixed(1);
    return '<svg viewBox="0 0 260 230"><defs><linearGradient id="aiG" x2="0" y2="1"><stop stop-color="#2d9fe0"/><stop offset="1" stop-color="#4b7ba0"/></linearGradient></defs><circle class="fond" cx="130" cy="115" r="98"/>' +
      (pc > 0 ? '<path class="arc" d="M130 203A88 88 0 ' + (pc > 50 ? 1 : 0) + ' 1 ' + x + ' ' + y + '"/><circle cx="' + x + '" cy="' + y + '" r="8" fill="#fff" stroke="#1a2430" stroke-width="2"/>' : '') +
      '<circle cx="130" cy="115" r="74" fill="url(#aiG)"/><circle cx="98" cy="80" r="9" fill="#2388c4" opacity=".6"/><circle cx="162" cy="142" r="17" fill="#2b93d0" opacity=".45"/>' +
      '<text x="130" y="96" font-size="14">' + haut + '</text><text x="130" y="' + (gros.length > 6 ? 125 : 129) + '" font-size="' + (gros.length > 9 ? 18 : gros.length > 6 ? 23 : 33) + '">' + esc(gros) + '</text><text x="130" y="151" font-size="13">' + bas + '</text></svg>';
  }
  function majImprimante() {
    var r = imp, en = r && r.connecte && (r.etat === 'RUNNING' || r.etat === 'PAUSE' || r.etat === 'PREPARE'), h;
    if (!r || !r.configure) h = cadran(0, '', 'À brancher', '');
    else if (!r.connecte) h = cadran(0, '', 'Éteinte', '');
    else if (!en) h = cadran(r.etat === 'FINISH' ? 100 : 0, '', IMP_ETATS[r.etat] || 'Prête', '');
    else {
      var m = r.restant > 0 ? r.restant : 0;
      h = cadran(r.pourcent || 0, r.etat === 'PAUSE' ? 'En pause' : 'Impression', (r.pourcent || 0) + ' %', m ? 'reste ' + (m >= 60 ? Math.floor(m / 60) + ' h ' + two(m % 60) : m + ' min') : '');
    }
    mettre('aiCad', h);
    var pause = r && r.etat === 'PAUSE';
    mettre('aiPause', ico(pause ? 'lecture' : 'pause') + (pause ? 'Reprendre' : 'Pause'));
    $('aiPause').disabled = $('aiStop').disabled = !en;
    $('aiLum').disabled = !(r && r.connecte);
    classe('aiLum', r && r.connecte && r.lumiere ? 'on' : '');
  }
  // Les mêmes gestes que sur la page Imprimante (avec la même question avant d'arrêter)
  $('aiPause').onclick = function () { $('impPause').onclick(); };
  $('aiStop').onclick = function () { $('impStop').onclick(); };
  $('aiLum').onclick = function () { $('impLum').onclick(); };
  $('aiCad').onclick = function () { show('imprimante'); };
  $('aiCam').onclick = function () { onglet = 'imprimante'; maj(); $('v-accueil').scrollTop = 0; };

  // ---- Mac mini ----
  function etatMac(d) { var e = d.alim || (d.bluetooth ? 'allume' : 'eteint'); return e === 'allume' && Date.now() - alimAttente < 4000 ? 'arret' : e; }
  function majMac() {
    var d = wAppareil('macmini'), e = d ? etatMac(d) : '', on = e === 'allume', t = d && d.stats, h = '';
    mettre('amEtat', !d ? 'Pas encore relié' : on ? 'En marche' : e === 'arret' ? 'Arrêt en cours…' : 'Éteint');
    classe('amSw', 'ac-sw' + (on ? ' on' : ''));
    $('amSw').setAttribute('aria-checked', on);
    classe('amImg', 'im' + (on ? '' : ' off'));
    if (on && t) h = '<div class="co" style="left:16px;top:88px">' + (t.cpu === undefined ? '–' : Math.round(t.cpu)) + ' %<small>Processeur</small></div><div class="co" style="right:16px;bottom:16px">' + (t.ram === undefined ? '–' : Math.round(t.ram)) + ' %<small>Mémoire</small></div>';
    mettre('amCo', h);
  }
  $('amSw').onclick = function () {
    var d = wAppareil('macmini'), e = d && etatMac(d);
    if (!d) return toast('Le Mac mini n\'est pas encore relié', true);
    if (e === 'allume') return macEteindre(d);
    toast(e === 'arret' ? 'Il est en train de s\'éteindre' : 'Rallume-le avec son bouton');
  };
  $('amImg').onclick = function () { var d = wAppareil('macmini'); if (d) { devSel = d.id; garder('appareil', d.id); renderDevices(); } show('appareils'); };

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
    if (onglet === 'photos' && Date.now() - photoT > (photoUrl ? VEILLE_PHOTO : 5000)) photoSuivante();
    if (onglet === 'imprimante') camera();
    majHero(); majLumiere(); majSon(); majImprimante(); majMac();
  }
  setInterval(function () {
    var d = wIphone();
    classe('navPt', d && (d.notifs || []).some(function (n) { return n.nonLu; }) ? 'on' : '');
    if (visible()) maj(); else npAccueil = false;
  }, 1000);
  maj();
})();
