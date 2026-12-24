// Ce que Pablo peut faire et ce qu'il sait : tout vient des autres sections du panneau.
// Chaque action a un nom court que l'IA choisit ; rien d'autre que cette liste ne peut être exécuté.
// « danger » : Pablo demande une confirmation avant (couper Internet, arrêter une impression…).
const PAGES = { accueil: 'Accueil', tele: 'Télé', appareils: 'Appareils et musique', imprimante: 'Imprimante 3D', maison: 'Maison',
  essence: 'Essence', colis: 'Colis', commissions: 'Commissions', ia: 'IA', photos: 'Photos', reglages: 'Réglages' };
const PRISE_IMPORTANTE = /mac|box|modem|rout|serveur|z200|wi-?fi|internet|imprimante|p1s|bambu/i;
const DELAI_ETAT = 1200;
const CRANS_CELL = 16;
const VOLUME_IR = /^vol(ume)?\.?\s*([+−-])/i;
const APPAREILS_IR = { son: 'la barre de son', tele: 'la télé', clim: 'le climatiseur', ventilo: 'le ventilateur', led: 'la bande de lumière' };

const plugins = () => global.panneauPlugins || {};

function lancer(plugin, action, params) {
  const p = plugins()[plugin], a = p && p.actions && p.actions[action];
  if (!a) throw new Error('Cette fonction n\'est pas disponible');
  return a.run(params || {});
}

// L'état d'une section, sans jamais bloquer la réponse de Pablo si un appareil ne répond pas
function avecDelai(promesse) {
  let t;
  const delai = new Promise(r => { t = setTimeout(() => r(null), DELAI_ETAT); });
  return Promise.race([Promise.resolve(promesse).catch(() => null), delai]).then(v => { clearTimeout(t); return v; });
}
function etat(id) {
  const p = plugins()[id];
  return p && p.status ? avecDelai(p.status()).then(v => souvenir(id, v)) : Promise.resolve(null);
}
// Une section trop lente à répondre : on prend son dernier état connu (10 minutes au plus)
const connus = {};
function souvenir(id, v) {
  if (v) connus[id] = { v, quand: Date.now() };
  const c = connus[id];
  return c && Date.now() - c.quand < 10 * 60000 ? c.v : null;
}

async function lireEtats() {
  const ids = ['meteo', 'infrarouge', 'prises', 'imprimante', 'appareils', 'colis', 'essence', 'box', 'sortie'];
  const tele = plugins().firetv ? avecDelai(lancer('firetv', 'encours')).then(v => souvenir('tele', v)) : null;
  const lus = await Promise.all(ids.map(etat).concat([tele]));
  const r = {};
  ids.concat(['tele']).forEach((id, i) => { r[id] = lus[i]; });
  return r;
}

const nombre = (v, min, max, defaut) => {
  const n = Math.round(Number.parseFloat(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : defaut;
};
const estOn = v => !/^(off|false|0|non|ferm|[ée]tein)/i.test(String(v));
const ONOFF = 'valeur : on ou off';

async function repeter(n, pause, faire) {
  for (let i = 0; i < n; i++) {
    if (i) await new Promise(r => setTimeout(r, pause));
    await faire();
  }
}

function musicien(e) {
  const l = ((e.appareils && e.appareils.appareils) || []).filter(a => a.musique && a.musique.titre && a.bluetooth);
  return l.find(a => a.musique.etat === 1) || l[0];
}

function actionsTele(ajouter) {
  const tv = plugins().firetv;
  if (!tv) return;
  const touche = (id, action, texte) => ajouter(id, texte, () => lancer('firetv', action));
  touche('tele.allumer', 'on', 'Allumer la télé');
  touche('tele.eteindre', 'off', 'Éteindre la télé');
  touche('tele.lecture_pause', 'play', 'Télé : bascule lecture / pause');
  touche('tele.accueil', 'home', 'Télé : menu principal, quitter l\'appli');
  touche('tele.retour', 'back', 'Télé : retour');
  touche('tele.avancer', 'ff', 'Télé : avancer');
  touche('tele.reculer', 'rew', 'Télé : reculer');
  touche('tele.muet', 'mute', 'Télé : couper ou remettre le son');
  touche('tele.karaoke', 'karaoke', 'Karaoké sur la télé avec la chanson de l\'iPhone');
  const volume = (id, action, texte) => ajouter(id, texte + ' ; valeur : nombre de crans, 1 à 15 (3 si rien n\'est dit)',
    v => repeter(nombre(v, 1, 15, 3), 300, () => lancer('firetv', action)));
  volume('tele.volume_plus', 'vup', 'Monter le son de la télé');
  volume('tele.volume_moins', 'vdown', 'Baisser le son de la télé');
  Object.keys(tv.actions).filter(k => /^app\d+$/.test(k)).forEach(k => touche('tele.' + k, k, 'Ouvrir ' + tv.actions[k].label + ' sur la télé'));
}

function actionsMaison(ajouter, e) {
  const p = e.prises || {};
  (p.barres || []).forEach((b, i) => {
    b.sorties.filter(s => s.code !== 'switch' || b.sorties.length === 1).forEach(s => {
      ajouter('prise.' + i + '.' + s.code, 'Courant de la prise « ' + s.nom + ' » (' + b.nom + ') ; ' + ONOFF,
        v => lancer('prises', 'basculer', { id: b.id, code: s.code, on: estOn(v) }),
        v => !estOn(v) && PRISE_IMPORTANTE.test(s.nom) && 'couper la prise ' + s.nom);
    });
  });
  (p.kasa || []).forEach((k, i) => {
    ajouter('lumiere.' + i, 'Lumière « ' + k.nom + ' » ; ' + ONOFF + (k.gradateur ? ', ou intensité de 1 à 100' : ''), v => {
      const n = /^\s*\d+/.test(String(v)) ? nombre(v, 0, 100, 0) : null;
      return n && k.gradateur ? lancer('prises', 'kasaLum', { id: k.id, lum: n }) : lancer('prises', 'kasaBasculer', { id: k.id, on: estOn(v) });
    });
  });
  const telecommandes = (e.infrarouge && e.infrarouge.telecommandes) || [];
  telecommandes.filter(t => t.volumeReglable && t.genre !== 'son').forEach(t => ajouter('ir.' + telecommandes.indexOf(t) + '.volume', 'Mettre le son de ' + (APPAREILS_IR[t.genre] || 'l\'appareil') + ' « ' + t.nom + ' » à un pourcentage ; valeur : 0 à 100', v => {
    const n = nombre(v, 0, 100, null);
    if (n === null) throw new Error('je n\'ai pas compris le pourcentage');
    return lancer('infrarouge', 'volume', { tel: t.id, niveau: n });
  }));
  telecommandes.forEach((t, i) => t.boutons.forEach((b, j) => {
    if (!b.appris || (t.genre === 'son' && VOLUME_IR.test(b.nom.trim()))) return;   // la barre joue l'iPhone en Bluetooth : son volume se règle là
    const { texte, max, defaut } = boutonIr(t, b);
    ajouter('ir.' + i + '.' + j, texte, v => lancer('infrarouge', 'envoyer', { tel: t.id, bouton: b.id, fois: nombre(v, 1, max, defaut) }));
  }));
}

// « Power » ou « Volume + » tout seuls ne suffisent pas à l'IA : on dit à quoi sert le bouton, et pour quel appareil
function boutonIr(t, b) {
  const qui = (APPAREILS_IR[t.genre] || 'l\'appareil') + ' « ' + t.nom + ' »', nom = b.nom.trim();
  if (/^(power|marche|on\s*\/|alimentation)/i.test(nom))
    return { texte: 'Allumer, rallumer, éteindre ou fermer ' + qui + ' (bouton ' + nom + ', le même pour allumer et éteindre)', max: 1, defaut: 1 };
  const volume = VOLUME_IR.exec(nom);
  if (volume)
    return { texte: (volume[2] === '+' ? 'Monter' : 'Baisser') + ' le son de ' + qui + ' ; valeur : combien de fois (1 à 30, 3 si rien n\'est dit)', max: 30, defaut: 3 };
  return { texte: 'Télécommande de ' + qui + ' : ' + nom + ' ; valeur : combien de fois (1 à 10, 1 si rien n\'est dit)', max: 10, defaut: 1 };
}

function actionsMusique(ajouter, e) {
  const a = musicien(e);
  if (!a) return;
  const cmd = (id, c, texte) => ajouter(id, texte + ' (' + a.nom + ')', () => lancer('appareils', 'media', { id: a.id, cmd: c, n: 1 }));
  cmd('musique.lecture', 'lecture', 'Faire jouer la musique');
  cmd('musique.pause', 'pause', 'Mettre la musique en pause');
  cmd('musique.suivante', 'suivant', 'Chanson suivante');
  cmd('musique.precedente', 'precedent', 'Chanson précédente');
  const { calme } = plugins().voix;   // la musique est baissée pendant qu'on parle : il connaît le vrai volume
  const changer = (id, sens, texte) => ajouter(id, texte + ' (' + a.nom + ') ; valeur : crans sur 16 (2 si rien n\'est dit)',
    v => calme.regler(a, calme.crans(a) + sens * nombre(v, 1, 16, 2)));
  changer('musique.volume_plus', 1, 'Monter le son du cell');
  changer('musique.volume_moins', -1, 'Baisser le son du cell');
  if (typeof a.musique.volume === 'number') ajouter('musique.volume', 'Mettre le son du cell (' + a.nom + ') à un pourcentage exact ; valeur : 0 à 100', v => {
    const n = nombre(v, 0, 100, null);
    if (n === null) throw new Error('je n\'ai pas compris le pourcentage');
    return calme.regler(a, Math.round(n * CRANS_CELL / 100));
  });
}

function actionsAppareils(ajouter, e) {
  const s = e.appareils || {};
  (s.appareils || []).forEach((a, i) => {
    if (s.sonnerie && s.sonnerie.configure) ajouter('sonner.' + i, 'Faire sonner « ' + a.nom + ' » pour le trouver', () => lancer('appareils', 'sonner', { id: a.id }));
    if (a.alim === 'allume') ajouter('eteindre_mac.' + i, 'Éteindre le Mac « ' + a.nom + ' »', () => lancer('appareils', 'eteindre', { id: a.id }), () => 'éteindre ' + a.nom);
  });
  if (s.sonnerie && s.sonnerie.active) ajouter('arreter_sonnerie', 'Arrêter la sonnerie', () => lancer('appareils', 'arreter'));
  if (e.imprimante && e.imprimante.connecte) {
    const imp = (id, action, texte, danger) => ajouter('imprimante.' + id, texte, () => lancer('imprimante', action), danger);
    imp('pause', 'pause', 'Mettre l\'impression 3D sur pause');
    imp('reprendre', 'reprendre', 'Reprendre l\'impression 3D');
    imp('arreter', 'arreter', 'Annuler l\'impression 3D pour de bon', () => 'annuler l\'impression pour de bon');
    ajouter('imprimante.lumiere', 'Lumière dans l\'imprimante 3D ; ' + ONOFF, v => lancer('imprimante', 'lumiere', { on: estOn(v) }));
  }
  if (plugins().reveil) {
    ajouter('reveil.arreter', 'Arrêter l\'alarme du réveil (sa chanson) ; le panneau dit ensuite l\'heure, la météo et les rendez-vous tout seul, alors ne les dis pas : réponds seulement « L\'alarme est arrêtée. »', () => lancer('reveil', 'arreter', { bonjour: true }));
    ajouter('reveil.silence', 'Arrêter le réveil au complet, sans dire la météo ni les rendez-vous (« tais-toi », « laisse-moi dormir »)', () => lancer('reveil', 'arreter'));
  }
  if (e.box && e.box.configure) ajouter('box.redemarrer', 'Redémarrer la box Internet', () => lancer('box', 'redemarrer'), () => 'redémarrer Internet');
}

function actionsGoogle(ajouter, e) {
  const g = e.sortie;
  if (!g || !g.actif) return;
  const qui = 'du Google Home, seulement si la personne parle du Google Home, de la voix de Pablo ou de la chanson du réveil (« le son » tout court, c\'est l\'iPhone),';
  ajouter('google.volume', 'Mettre le son ' + qui + ' à un pourcentage exact ; valeur : 0 à 100', v => {
    const n = nombre(v, 0, 100, null);
    if (n === null) throw new Error('je n\'ai pas compris le pourcentage');
    return lancer('sortie', 'volume', { pour: n });
  });
  const changer = (id, sens, texte) => ajouter(id, texte + ' le son ' + qui + ' ; valeur : de combien de points de pourcentage (15 si rien n\'est dit)',
    v => lancer('sortie', 'volume', { plus: sens * nombre(v, 1, 100, 15) }));
  changer('google.volume_plus', 1, 'Monter');
  changer('google.volume_moins', -1, 'Baisser');
}

// « Bonne nuit » : la lumière de la chambre (toutes les lumières si aucune ne porte ce nom) et la télé, rien d'autre
async function bonneNuit(e) {
  const kasa = (e.prises && e.prises.kasa) || [], chambre = kasa.filter(k => /chambre/i.test(k.nom));
  const lumieres = (chambre.length ? chambre : kasa).filter(k => k.on);
  // Une télé déjà fermée ne répond pas toujours : ce n'est pas une erreur à dire
  const tele = plugins().firetv ? lancer('firetv', 'off').catch(err => console.error('[voix] bonne nuit, télé : ' + err.message)) : null;
  await Promise.all(lumieres.map(k => lancer('prises', 'kasaBasculer', { id: k.id, on: false })).concat(tele));
}

// ecran(evenement) : ce que la page de la tablette fait elle-même (changer de page, écran noir)
function catalogue(e, ecran) {
  const liste = {};
  const ajouter = (id, texte, faire, danger) => { liste[id] = { texte, faire, danger: danger || (() => false) }; };
  actionsTele(ajouter);
  actionsMaison(ajouter, e);
  actionsMusique(ajouter, e);
  actionsAppareils(ajouter, e);
  actionsGoogle(ajouter, e);
  ajouter('bonne_nuit', 'Bonne nuit : éteindre la lumière de la chambre et la télé', () => bonneNuit(e));
  Object.keys(PAGES).forEach(p => ajouter('page.' + p, 'Montrer la page ' + PAGES[p] + ' sur l\'écran', () => ecran({ page: p })));
  ajouter('ecran.eteindre', 'Mettre l\'écran du panneau en noir (« éteins l\'écran »)', () => ecran({ noir: true }));
  return liste;
}

// ---- Ce qui se passe en ce moment, en texte, pour l'IA ----
function texteMaison(e) {
  const l = [], p = e.prises || {}, ir = e.infrarouge || {};
  if (ir.etat && ir.etat.enLigne && ir.etat.temp !== null) l.push('Dans la maison : ' + ir.etat.temp + ' °C, humidité ' + ir.etat.hum + ' %');
  (p.kasa || []).forEach(k => l.push('Lumière « ' + k.nom + ' » : ' + (k.enLigne ? (k.on ? 'allumée' : 'éteinte') + (k.lum === null ? '' : ', intensité ' + k.lum + ' %') : 'injoignable')));
  (p.barres || []).forEach(b => l.push('Barre « ' + b.nom + ' » : ' + (b.enLigne ? b.sorties.map(s => s.nom + ' ' + (s.on ? 'allumée' : 'éteinte')).join(', ') : 'injoignable')));
  (ir.telecommandes || []).forEach(t => l.push('« ' + t.nom + ' » : on ne sait pas s\'il est allumé (télécommande à sens unique)' + (t.genre !== 'son' && typeof t.volume === 'number' ? ', son à environ ' + t.volume + ' %' : '')));
  return l;
}
function texteGoogle(g) {
  if (!g || !g.actif) return [];
  return ['Google Home « ' + g.nom + ' » (ta voix sort de là)' + (g.volume === null ? '' : ' : volume ' + g.volume + ' %') + (g.chanson ? ', la chanson du réveil joue : « ' + g.chanson + ' »' : '')];
}
function texteTele(t) {
  if (!t) return [];
  if (t.accueil) return ['Télé : au menu principal'];
  const nom = t.appNom || t.bouton;
  return nom ? ['Télé : ' + nom + (t.titre ? ', « ' + t.titre + ' »' : '')] : [];
}
function texteImprimante(i) {
  if (!i || !i.configure) return [];
  if (!i.connecte) return ['Imprimante 3D : éteinte ou injoignable'];
  if (i.etat !== 'RUNNING' && i.etat !== 'PAUSE') return ['Imprimante 3D : n\'imprime rien'];
  return ['Imprimante 3D : ' + (i.etat === 'PAUSE' ? 'sur pause' : 'imprime') + ' « ' + i.fichier + ' », ' + (i.pourcent || 0) + ' %, il reste ' + (i.restant || 0) + ' minutes'];
}
function texteAppareils(e) {
  const l = [], m = musicien(e);
  if (m) l.push('Musique sur ' + m.nom + ' : « ' + m.musique.titre + ' » de ' + (m.musique.artiste || '?') + (m.musique.etat === 1 ? ' (joue)' : ' (en pause)') +
    (typeof m.musique.volume === 'number' ? ', son du cell à ' + Math.round(plugins().voix.calme.crans(m) * 100 / CRANS_CELL) + ' %' : ''));
  ((e.appareils && e.appareils.appareils) || []).filter(a => !a.cache).forEach(a => {
    // Le texte des messages reste à la maison : l'IA sait seulement de qui ils viennent
    const n = (a.notifs || []).slice(0, 8).map(x => (x.nomApp || 'appli') + (x.titre ? ' de ' + x.titre : ''));
    l.push('Appareil « ' + a.nom + ' » : ' + (a.bluetooth ? 'connecté' : 'pas connecté') + (a.batterie > 0 ? ', pile ' + a.batterie + ' %' : '') +
      (n.length ? ', notifications : ' + n.join(' ; ') : ''));
  });
  return l;
}
function texteDehors(e) {
  const l = [], w = e.meteo && e.meteo.meteo, es = e.essence && e.essence.meilleur;
  if (w) l.push('Météo à ' + w.ville + ' : ' + w.temp + ' °C, ' + w.description + ', maximum ' + w.max + ', minimum ' + w.min + ', vent ' + w.vent + ' km/h');
  if (es) l.push('Essence la moins chère : ' + es.prix + ' ¢ le litre, ' + (es.marque || es.nom) + ', ' + es.rue);
  ((e.colis && e.colis.colis) || []).slice(0, 8).forEach(c => l.push('Colis « ' + c.nom + ' » (' + c.transporteurNom + ')' + (c.prevu ? ', prévu le ' + c.prevu : '')));
  return l;
}
function contexte(e) {
  const quand = new Date().toLocaleString('fr-CA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false });
  return ['Date et heure : ' + quand].concat(texteDehors(e), texteMaison(e), texteGoogle(e.sortie), texteTele(e.tele), texteAppareils(e), texteImprimante(e.imprimante)).join('\n');
}

module.exports = { lireEtats, catalogue, contexte };
