// Vraies photos des appareils : <img data-produit="macmini">.
// Le fond blanc est enlevé ici, une seule fois, puis la photo détourée est gardée en mémoire.
// Tant que la photo n'est pas téléchargée (pas d'Internet), on montre l'ancien dessin (rien si dessin est vide).
(function () {
  // contour : objet blanc sur fond blanc, découpé en suivant ses coins
  // zone : partie de la photo à garder [x, y, largeur, hauteur] (0 à 1)
  // clair : à partir de quelle clarté un point collé au bord fait partie du fond ; coin : photo déjà droite, on arrondit
  var PRODUITS = {
    iphone: { f: 'iphone-bleu.png', zone: [0.34, 0.18, 0.32, 0.64], clair: 225 },
    macmini: { f: 'macmini.png', clair: 243 },
    imprimante: { f: 'imprimante.jpg', clair: 150 },
    rm4mini: { f: 'rm4mini.jpg', clair: 150, dessin: 'thermostat' },
    hs220: { f: 'hs220.jpg', zone: [0.625, 0.418, 0.279, 0.424], coin: 0.04, dessin: 'lampes' },
    gigahub: { f: 'gigahub.webp', dessin: '' },
    jbl: { f: 'jbl.png', dessin: '' },
    geeni: { f: 'geeni.png', dessin: '', contour: [[0.278, 0.047], [0.327, 0.083], [0.913, 0.785], [0.911, 0.853], [0.816, 0.928], [0.755, 0.95], [0.69, 0.926], [0.655, 0.883], [0.142, 0.23], [0.128, 0.19], [0.13, 0.13], [0.155, 0.1]] }
  };
  var COTE = 640, pretes = {}, encours = {};

  function toile(l, h) { var c = document.createElement('canvas'); c.width = l; c.height = h; return c; }

  // Le fond part des bords de l'image et s'arrête à l'objet
  function fond(p, l, h, clair) {
    var vu = new Uint8Array(l * h), pile = [], i, x, y;
    function voir(k) {
      if (vu[k]) return;
      if (p[k * 4 + 3] > 8 && Math.min(p[k * 4], p[k * 4 + 1], p[k * 4 + 2]) < clair) return;
      vu[k] = 1; pile.push(k);
    }
    for (x = 0; x < l; x++) { voir(x); voir((h - 1) * l + x); }
    for (y = 0; y < h; y++) { voir(y * l); voir(y * l + l - 1); }
    while (pile.length) {
      i = pile.pop(); x = i % l;
      if (x) voir(i - 1);
      if (x < l - 1) voir(i + 1);
      if (i >= l) voir(i - l);
      if (i < l * (h - 1)) voir(i + l);
    }
    return vu;
  }
  // Un point du contour touche au fond : à moitié transparent, pour ne pas avoir de liséré blanc
  function effacer(p, l, h, vu) {
    for (var k = 0; k < l * h; k++) {
      if (vu[k]) { p[k * 4 + 3] = 0; continue; }
      var x = k % l, n = (x && vu[k - 1] ? 1 : 0) + (x < l - 1 && vu[k + 1] ? 1 : 0) + (k >= l && vu[k - l] ? 1 : 0) + (k < l * (h - 1) && vu[k + l] ? 1 : 0);
      if (n) p[k * 4 + 3] = n > 1 ? 60 : 130;
    }
  }
  function cadre(p, l, h) {
    var a = l, b = h, c = 0, d = 0;
    for (var y = 0; y < h; y++) for (var x = 0; x < l; x++) if (p[(y * l + x) * 4 + 3] > 40) {
      if (x < a) a = x;
      if (x > c) c = x;
      if (y < b) b = y;
      if (y > d) d = y;
    }
    return c > a && d > b ? [a, b, c - a + 1, d - b + 1] : [0, 0, l, h];
  }
  function arrondir(x, l, h, r) {
    x.beginPath(); x.moveTo(r, 0);
    x.arcTo(l, 0, l, h, r); x.arcTo(l, h, 0, h, r); x.arcTo(0, h, 0, 0, r); x.arcTo(0, 0, l, 0, r);
    x.closePath(); x.clip();
  }
  function detourer(im, o) {
    var z = o.zone || [0, 0, 1, 1], sl = im.naturalWidth * z[2], sh = im.naturalHeight * z[3], g, x, d, q, r;
    var c = toile(Math.round(sl), Math.round(sh));
    x = c.getContext('2d');
    if (o.coin) arrondir(x, c.width, c.height, c.width * o.coin);
    if (o.contour) {
      x.beginPath(); o.contour.forEach(function (q) { x.lineTo(q[0] * c.width, q[1] * c.height); });
      x.closePath(); x.clip();
    }
    x.drawImage(im, im.naturalWidth * z[0], im.naturalHeight * z[1], sl, sh, 0, 0, c.width, c.height);
    d = x.getImageData(0, 0, c.width, c.height);
    if (o.clair) { effacer(d.data, c.width, c.height, fond(d.data, c.width, c.height, o.clair)); x.putImageData(d, 0, 0); }
    q = cadre(d.data, c.width, c.height);
    r = Math.min(1, COTE / Math.max(q[2], q[3]));
    g = toile(Math.round(q[2] * r), Math.round(q[3] * r));
    x = g.getContext('2d'); x.imageSmoothingQuality = 'high';
    x.drawImage(c, q[0], q[1], q[2], q[3], 0, 0, g.width, g.height);
    return g.toDataURL('image/png');
  }

  function poser(nom) {
    var l = document.querySelectorAll('img[data-produit="' + nom + '"]');
    for (var i = 0; i < l.length; i++) if (l[i].getAttribute('src') !== pretes[nom]) { l[i].src = pretes[nom]; l[i].setAttribute('data-ok', '1'); }
  }
  function charger(nom) {
    var o = PRODUITS[nom], im = new Image();
    if (encours[nom]) return;
    encours[nom] = true;
    im.onload = function () {
      try { pretes[nom] = detourer(im, o); } catch (e) { pretes[nom] = im.src; }
      poser(nom);
    };
    im.onerror = function () {
      if (o.dessin !== '') { pretes[nom] = '/images/' + (o.dessin || nom) + '.png'; poser(nom); }
      setTimeout(function () { encours[nom] = false; charger(nom); }, 60000);
    };
    im.src = '/produits/' + o.f;
  }
  var VIDE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  // Pour les pages construites en texte : <img src="' + photoProduit('hs220') + '" data-produit="hs220">
  window.photoProduit = function (nom) { charger(nom); return pretes[nom] || VIDE; };
  for (var n in PRODUITS) charger(n);
})();
