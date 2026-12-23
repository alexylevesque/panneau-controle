// Météo (Open-Meteo, gratuit, sans clé) + qualité de la connexion.
const https = require('https');
const net = require('net');

const CODES = {
  0: ['☀️', 'Ensoleillé'], 1: ['🌤️', 'Plutôt ensoleillé'], 2: ['⛅', 'Partiellement nuageux'], 3: ['☁️', 'Nuageux'],
  45: ['🌫️', 'Brouillard'], 48: ['🌫️', 'Brouillard givrant'],
  51: ['🌦️', 'Bruine légère'], 53: ['🌦️', 'Bruine'], 55: ['🌧️', 'Bruine forte'], 56: ['🌧️', 'Bruine verglaçante'], 57: ['🌧️', 'Bruine verglaçante'],
  61: ['🌦️', 'Pluie légère'], 63: ['🌧️', 'Pluie'], 65: ['🌧️', 'Forte pluie'], 66: ['🌧️', 'Pluie verglaçante'], 67: ['🌧️', 'Pluie verglaçante'],
  71: ['🌨️', 'Neige légère'], 73: ['🌨️', 'Neige'], 75: ['❄️', 'Forte neige'], 77: ['🌨️', 'Grains de neige'],
  80: ['🌦️', 'Averses'], 81: ['🌧️', 'Averses'], 82: ['⛈️', 'Fortes averses'], 85: ['🌨️', 'Averses de neige'], 86: ['❄️', 'Averses de neige'],
  95: ['⛈️', 'Orages'], 96: ['⛈️', 'Orages et grêle'], 99: ['⛈️', 'Orages et grêle'],
};

function getJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 8000 }, res => {
      let d = ''; res.on('data', c => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')); });
  });
}

// Temps pour ouvrir une connexion vers Internet = qualité du Wi-Fi/Internet.
function ping(host, port) {
  return new Promise(resolve => {
    const t = Date.now();
    const s = net.connect({ host, port, timeout: 3000 }, () => { s.destroy(); resolve(Date.now() - t); });
    s.on('error', () => resolve(null)); s.on('timeout', () => { s.destroy(); resolve(null); });
  });
}

// Heures du lever et du coucher du soleil, calculées sur place (pas besoin d'Internet).
// Algorithme du « Almanac for Computers » (US Naval Observatory), précis à 1-2 minutes près.
function soleil(lat, lon, quand) {
  const rad = Math.PI / 180, d = quand || new Date();
  const debut = Date.UTC(d.getFullYear(), 0, 0);
  const jour = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - debut) / 86400000);
  const lngH = lon / 15;
  function heure(lever) {
    const t = jour + ((lever ? 6 : 18) - lngH) / 24;
    const M = 0.9856 * t - 3.289;
    let L = M + 1.916 * Math.sin(M * rad) + 0.020 * Math.sin(2 * M * rad) + 282.634;
    L = ((L % 360) + 360) % 360;
    let RA = Math.atan(0.91764 * Math.tan(L * rad)) / rad;
    RA = ((RA % 360) + 360) % 360;
    RA = (RA + Math.floor(L / 90) * 90 - Math.floor(RA / 90) * 90) / 15;
    const sinDec = 0.39782 * Math.sin(L * rad), cosDec = Math.cos(Math.asin(sinDec));
    const cosH = (Math.cos(90.833 * rad) - sinDec * Math.sin(lat * rad)) / (cosDec * Math.cos(lat * rad));
    if (cosH > 1 || cosH < -1) return null;
    const H = (lever ? 360 - Math.acos(cosH) / rad : Math.acos(cosH) / rad) / 15;
    const UT = (((H + RA - 0.06571 * t - 6.622 - lngH) % 24) + 24) % 24;
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) + UT * 3600000;
  }
  const lever = heure(true); let coucher = heure(false);
  if (lever && coucher && coucher < lever) coucher += 86400000;
  return { lever, coucher };
}

module.exports = (cfg) => {
  const lat = cfg.latitude || 46.04, lon = cfg.longitude || -73.11, ville = cfg.ville || 'Sorel-Tracy';
  let cache = null, cacheAt = 0;

  async function meteo() {
    if (cache && Date.now() - cacheAt < 10 * 60 * 1000) return cache; // 10 min
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      '&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max' +
      '&timezone=America%2FToronto&forecast_days=1';
    const j = await getJSON(url);
    const c = CODES[j.current.weather_code] || ['🌡️', ''];
    cache = {
      ville, icone: c[0], description: c[1],
      temp: Math.round(j.current.temperature_2m),
      max: Math.round(j.daily.temperature_2m_max[0]), min: Math.round(j.daily.temperature_2m_min[0]),
      jour: (CODES[j.daily.weather_code[0]] || ['', ''])[1], precip: j.daily.precipitation_probability_max[0] || 0,
      vent: Math.round(j.current.wind_speed_10m),
    };
    cacheAt = Date.now();
    return cache;
  }

  return {
    name: 'Météo',
    icon: '⛅',
    actions: {},
    async status() {
      const out = { soleil: soleil(lat, lon) };
      try { out.meteo = await meteo(); } catch (e) { out.meteo = null; }
      const ms = await ping('1.1.1.1', 443); // NOSONAR : serveur public de Cloudflare, pour mesurer Internet
      out.reseau = ms === null ? { niveau: 0, texte: 'Hors ligne' }
        : ms < 60 ? { niveau: 4, texte: 'Excellent', ms } : ms < 150 ? { niveau: 3, texte: 'Bon', ms }
        : ms < 400 ? { niveau: 2, texte: 'Moyen', ms } : { niveau: 1, texte: 'Faible', ms };
      out.texte = out.meteo ? `${out.meteo.icone} ${out.meteo.temp}° · ${out.meteo.description} · ${ville}` : 'Météo indisponible';
      return out;
    },
  };
};
