// Page Disques : l'espace libre et la santé de chaque disque de la tour. Un point rouge dans le menu si un disque lâche.
(function () {
  var RANGS = [['ok', 'Bonne santé'], ['moyen', 'À surveiller'], ['mal', 'Commence à lâcher']];
  var INSTALLER = 'curl -fsSL https://raw.githubusercontent.com/alexylevesque/panneau-controle/main/serveur/installer-disques.sh | bash';
  var avant = '';

  function virgule(n) { return n.toFixed(1).replace(/\.0$/, '').replace('.', ','); }
  function taille(o) { return o >= 1e12 ? virgule(o / 1e12) + ' To' : Math.round(o / 1e9) + ' Go'; }
  function age(h) {
    var ans = h / 8766;
    if (ans >= 1) return virgule(ans) + (ans >= 2 ? ' ans' : ' an');
    return h >= 48 ? Math.round(h / 24) + ' jours' : h + ' h';
  }
  function barre(pct) {
    return '<div class="dq-barre"><i class="' + (pct >= 90 ? 'mal' : pct >= 75 ? 'moyen' : '') + '" style="width:' + Math.min(100, pct) + '%"></i></div>';
  }
  function espace(e) {
    return '<div class="ph-card dq-e"><small>' + esc(e.nom) + '</small><b>' + taille(e.libreGo * 1e9) + '<i>libres sur ' + taille(e.totalGo * 1e9) + '</i></b>' + barre(e.pct) + '</div>';
  }
  // La musique est sur un disque de films : l'espace libre est déjà compté dans Films
  function musique(m) {
    return '<div class="ph-card dq-e"><small>Musique</small><b>' + (m.taille ? taille(m.taille) + '<i>de chansons</i>' : '…<i>je compte tes chansons</i>') + '</b><p>Partage l\'espace libre des films</p></div>';
  }
  function mesure(nom, valeur) { return '<div><small>' + nom + '</small><b>' + valeur + '</b></div>'; }
  function sante(d) {
    if (d.disparu) return ['mal', 'Disparu'];
    return RANGS[d.rang] || ['', 'Santé inconnue'];
  }
  // « WDC WD20EFRX-68EUZN0 » -> « WD20EFRX » : la marque est déjà dans le titre
  function modele(m) { return m.replace(/^(WDC|SAMSUNG|TOSHIBA) (SSD )?/i, '').split('-')[0]; }
  function occupation(d) {
    if (d.disparu) return '';
    if (!d.espaces.length) return '<p class="dq-ou">Pas encore utilisé</p>';
    var total = 0, libre = 0;
    d.espaces.forEach(function (e) { total += e.total; libre += e.libre; });
    var pct = Math.round(100 * (1 - libre / total));
    return '<p class="dq-ou">' + esc(d.espaces.map(function (e) { return e.nom; }).join(' · ')) + '<span>' + taille(libre) + ' libres</span></p>' + barre(pct);
  }
  function disque(d) {
    var s = sante(d), m = '';
    if (d.temp !== undefined) m += mesure('Chaleur', d.temp + ' °C');
    if (d.heures !== undefined) m += mesure('A roulé', age(d.heures));
    if (d.vie !== undefined) m += mesure('Vie restante', d.vie + ' %');
    return '<div class="ph-card dq-d ' + s[0] + '">' +
      '<div class="dq-t"><svg class="li"><use href="#i-disque"/></svg><div><b>' + esc(d.marque) + ' · ' + taille(d.taille) + '</b>' +
      '<small>' + (d.ssd ? 'SSD · ' : '') + esc(modele(d.modele)) + (d.serie ? ' · …' + esc(d.serie) : '') + '</small></div></div>' +
      '<span class="dq-s">' + s[1] + '</span>' +
      (d.raisons.length ? '<p class="dq-r">' + d.raisons.map(esc).join('<br>') + '</p>' : '') +
      (m ? '<div class="dq-m">' + m + '</div>' : '') + '<div class="dq-n"></div>' + occupation(d) +
      (d.disparu ? '<button class="pt-b" data-cle="' + esc(d.cle) + '">Je l\'ai enlevé moi-même</button>' : '') + '</div>';
  }
  function avis(r) {
    if (!r.installe) return '<div class="ph-card dq-avis"><b>Il reste une commande à coller sur la tour pour voir la santé</b><code>' + esc(INSTALLER) + '</code></div>';
    if (r.vieux) return '<div class="ph-card dq-avis"><b>La santé n\'a pas été lue depuis plus de 2 heures</b><small>Redémarre la tour quand rien ne roule dessus. Si ça reste, dis-le à Claude.</small></div>';
    return '';
  }

  function charger() {
    api('GET', '/api/disques/status', null, function (r) {
      if (!r || !r.disques) {
        if (!avant) $('dqPage').innerHTML = '<div class="mq-vide">La tour ne répond pas.</div>';
        return;
      }
      $('navDisques').setAttribute('data-v', 'disques'); $('navDisques').style.display = '';
      var lache = r.disques.filter(function (d) { return d.rang === 2; }).length;
      $('navDisquesPt').className = lache ? 'on' : '';
      window.dqLache = lache;
      var h = avis(r) + '<div class="section">Espace libre</div><div class="dq-g">' + r.espaces.map(espace).join('') + (r.musique ? musique(r.musique) : '') + '</div>' +
        '<div class="section">Santé des disques' + (r.lu ? '<small>Lue à ' + new Date(r.lu).getHours() + ':' + two(new Date(r.lu).getMinutes()) + '</small>' : '') + '</div>' +
        '<div class="dq-g">' + r.disques.sort(function (a, b) { return (b.rang || 0) - (a.rang || 0); }).map(disque).join('') + '</div>';
      if (h === avant) return;   // rien de neuf : la tablette est lente, on ne redessine pas
      avant = h;
      $('dqPage').innerHTML = h;
    });
  }
  $('dqPage').onclick = function (e) {
    var b = e.target.closest('button[data-cle]');
    if (!b) return;
    api('POST', '/api/disques/action/oublier', { cle: b.getAttribute('data-cle') }, function (r) {
      toast(r && r.ok ? r.result : (r && r.error) || 'Erreur', !r || !r.ok);
      charger();
    });
  };

  window.dqOuvrir = charger;
  // La page n'apparaît que sur la tour : sur la tablette, le plugin ne répond pas
  charger();
  setInterval(charger, 60000);
})();
