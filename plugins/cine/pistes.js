// Le nom de chaque piste de son et de sous-titres. Pour le français, on dit si c'est la version du Québec ou de la France,
// mais seulement quand le fichier le dit ou quand quelqu'un l'a marquée dans Ciné. Sinon le nom reste neutre.
const { simple } = require('./titres');

const LANGUES = {
  fr: 'Français', en: 'Anglais', es: 'Espagnol', de: 'Allemand', it: 'Italien', ja: 'Japonais', pt: 'Portugais',
};
const COURT = { fre: 'fr', fra: 'fr', eng: 'en', spa: 'es', ger: 'de', deu: 'de', ita: 'it', jpn: 'ja', por: 'pt' };
const REGIONS = { qc: 'QC', fr: 'France', int: 'international' };

const langueDe = s => {
  const code = String(s.Language || '').toLowerCase().split(/[-_]/)[0];
  return COURT[code] || code;
};

// « VFQ », « Français (Canada) », « fr-CA »… Rend 'qc', 'fr', 'int' ou ''
function regionDe(s) {
  const texte = simple(`${s.Language || ''} ${s.Title || ''}`);
  if (/\b(?:vfq|qc|quebec\w*|canad\w*|(?:fr|fre|fra) ca)\b/.test(texte)) return 'qc';
  if (/\b(?:vff|truefrench|france|parisian|(?:fr|fre|fra) fr)\b/.test(texte)) return 'fr';
  return /\b(?:vfi|international\w*)\b/.test(texte) ? 'int' : '';
}

// Le nom du fichier ne dit pas de quelle piste il parle : il compte seulement s'il y a une seule piste en français
function regionDuFichier(chemin) {
  const texte = simple(String(chemin || '').split('/').pop());
  const trouvees = [['vfq', 'qc'], ['vff', 'fr'], ['truefrench', 'fr'], ['vfi', 'int']].filter(([mot]) => texte.split(' ').includes(mot)).map(x => x[1]);
  return new Set(trouvees).size === 1 ? trouvees[0] : '';
}

function precisions(s, region) {
  const titre = simple(s.Title || '');
  const p = [];
  if (region) p.push(REGIONS[region]);
  if (/\bcomment(?:aires?|ary)\b/.test(titre)) p.push('commentaires');
  if (/\b(?:audio ?description|descriptive|audiovision)\b/.test(titre)) p.push('audiodescription');
  if (s.IsForced) p.push('forcés');
  return p.length ? ` (${p.join(', ')})` : '';
}

// « quebec » : le numéro de la piste de son marquée à la main comme étant celle du Québec
function decrire(source, type, quebec) {
  const flux = (source.MediaStreams || []).filter(s => s.Type === type);
  const francais = flux.filter(s => langueDe(s) === 'fr');
  const vus = {};
  return flux.map(s => {
    const langue = langueDe(s);
    let region = '';
    if (langue === 'fr') {
      region = regionDe(s);
      if (!region && type === 'Audio' && francais.length === 1) region = regionDuFichier(source.Path);
      if (type === 'Audio' && Number.isInteger(quebec)) {
        if (s.Index === quebec) region = 'qc';
        else if (region === 'qc') region = '';   // la personne a l'oreille : ce qu'elle a marqué gagne
      }
    }
    let nom = (LANGUES[langue] || s.Title || s.DisplayTitle || 'Piste') + (LANGUES[langue] ? precisions(s, region) : '');
    vus[nom] = (vus[nom] || 0) + 1;
    if (vus[nom] > 1) nom += ' ' + vus[nom];
    return { index: s.Index, langue, region, nom, texte: !!s.IsTextSubtitleStream };
  });
}

module.exports = { decrire };
