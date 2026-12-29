// Ce que la santé (SMART) d'un disque veut dire, en mots simples.
// rang : 0 = bonne santé, 1 = à surveiller, 2 = commence à lâcher, null = santé inconnue.
// defauts : le nombre de secteurs abîmés. S'il monte, le disque se dégrade, même si le rang reste pareil.
const brut = (s, id) => (s.attributs?.[id]?.brut ?? 0) % 2 ** 32;   // certains disques rangent autre chose plus haut

// Le pourcentage de vie qui reste à un SSD, s'il le donne (177 : Samsung)
function vieRestante(s) {
  const nvme = s.nvme_smart_health_information_log;
  if (nvme) return Math.max(0, 100 - nvme.percentage_used);
  return s.attributs?.[177]?.valeur;
}

function juger(s, ssd) {
  if (!s) return { rang: null, defauts: 0, raisons: [] };
  const graves = [], legers = [], nvme = s.nvme_smart_health_information_log || {};
  const pluriel = (n, un, plusieurs) => n + ' ' + (n > 1 ? plusieurs : un);
  const remplaces = brut(s, 5), illisibles = Math.max(brut(s, 197), brut(s, 198)), erreurs = brut(s, 187) + (nvme.media_errors || 0);
  const temp = s.temperature?.current, vie = vieRestante(s);

  if (s.smart_status?.passed === false || nvme.critical_warning) graves.push('Le disque dit lui-même qu\'il va briser');
  else if (Object.values(s.attributs || {}).some(a => a.rate === 'now')) graves.push('Une mesure du disque a dépassé sa limite');
  if (illisibles) graves.push(pluriel(illisibles, 'secteur illisible', 'secteurs illisibles'));
  if (remplaces) legers.push(pluriel(remplaces, 'secteur abîmé, déjà remplacé', 'secteurs abîmés, déjà remplacés'));
  if (erreurs) legers.push(pluriel(erreurs, 'erreur de lecture', 'erreurs de lecture'));
  if (vie !== undefined && vie <= 10) legers.push('Le SSD est presque usé');
  if (temp >= (ssd ? 70 : 55)) legers.push('Il a chaud (' + temp + ' °C)');

  let rang = 0;
  if (graves.length) rang = 2;
  else if (legers.length) rang = 1;
  return { rang, defauts: remplaces + illisibles + erreurs, raisons: graves.concat(legers) };
}

function details(s, ssd) {
  if (!s) return {};
  return { temp: s.temperature?.current, heures: s.power_on_time?.hours, vie: ssd ? vieRestante(s) : undefined, lu: s.lu };
}

module.exports = { juger, details };
