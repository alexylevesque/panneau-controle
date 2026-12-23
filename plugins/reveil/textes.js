// Ce que Pablo dit le matin : l'heure, la météo et les rendez-vous, en phrases faites pour être dites à voix haute.
const MAX_RDV = 8, MAX_TITRE = 80;

function heure(h, m) {
  let t = h + ' heures';
  if (h === 0) t = 'minuit';
  else if (h === 1) t = 'une heure';
  else if (h === 12) t = 'midi';
  return m ? t + ' ' + m : t;
}

// L'heure est à part : le reste est fabriqué d'avance, pendant la chanson
function ilEst(d) {
  return 'Il est ' + heure(d.getHours(), d.getMinutes()) + '.';
}

function bonjour(d) {
  const jour = d.toLocaleDateString('fr-CA', { weekday: 'long', day: 'numeric', month: 'long' });
  return (d.getHours() < 12 ? 'Bon matin' : 'Salut') + ' Alexy! On est ' + jour + '.';
}

function meteo(w) {
  if (!w) return 'Je n\'ai pas réussi à avoir la météo.';
  let t = 'Dehors, il fait ' + w.temp + '°' + (w.description ? ', ' + w.description.toLowerCase() : '') + '. Aujourd\'hui';
  if (w.jour) t += ' : ' + w.jour.toLowerCase();
  t += ', maximum ' + w.max + '°, minimum ' + w.min + '°.';
  if (w.precip >= 30) t += ' Il y a ' + w.precip + ' % de chances de précipitations.';
  return t;
}

// L'iPhone écrit la date à sa façon : « 23 déc. 2026 à 09:00 », « 9 h 00 », « 9:00 PM »… On prend la dernière heure de la ligne.
// Minuit pile ou pas d'heure du tout : c'est un événement de toute la journée.
function minutes(ligne) {
  const l = [...ligne.matchAll(/(\d{1,2})\s?[:h]\s?(\d{2})(?::\d{2})?(?:\s?([ap])\.?\s?m)?/gi)].pop();
  if (!l) return 0;
  let h = Number(l[1]) % 24;
  if (l[3]) h = h % 12 + (/p/i.test(l[3]) ? 12 : 0);
  return h * 60 + Number(l[2]);
}

// Le texte envoyé par le raccourci : les dates de début, une ligne « --- », puis les titres dans le même ordre
function lireRdv(texte) {
  const lignes = String(texte).split(/\r?\n/).map(l => l.trim());
  const coupe = lignes.findIndex(l => /^[-—–]+$/.test(l));   // l'iPhone change parfois « --- » en « —- »
  if (coupe < 0) throw new Error('Les rendez-vous reçus de l\'iPhone sont mal placés : il manque la ligne « --- »');
  const dates = lignes.slice(0, coupe).filter(Boolean), titres = lignes.slice(coupe + 1).filter(Boolean);
  const pareil = dates.length === titres.length;   // sinon on ne sait pas quelle heure va avec quel titre
  return titres.map((titre, i) => ({ titre: titre.slice(0, MAX_TITRE), debut: pareil ? minutes(dates[i]) : null }))
    .sort((a, b) => (a.debut || 0) - (b.debut || 0));
}

function rendezVous(l) {
  if (!l.length) return 'Tu n\'as rien à ton calendrier aujourd\'hui.';
  const un = r => {
    if (r.debut === null) return r.titre + '.';
    if (!r.debut) return 'Toute la journée : ' + r.titre + '.';
    return 'À ' + heure(Math.floor(r.debut / 60), r.debut % 60) + ' : ' + r.titre + '.';
  };
  const reste = l.length - MAX_RDV;
  return 'Tu as ' + (l.length > 1 ? l.length + ' choses' : 'une chose') + ' à ton calendrier aujourd\'hui. ' +
    l.slice(0, MAX_RDV).map(un).join(' ') + (reste > 0 ? ' Et ' + reste + ' de plus.' : '');
}

module.exports = { bonjour, ilEst, meteo, lireRdv, rendezVous };
