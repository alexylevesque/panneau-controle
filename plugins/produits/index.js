// Vraies photos des appareils (iPhone, Mac mini, imprimante…).
// Elles appartiennent aux fabricants : elles ne sont donc pas dans le dépôt. Le panneau les télécharge
// une fois dans public/produits/, puis public/produits.js enlève leur fond.
const https = require('https');
const fs = require('fs');
const path = require('path');

const DOSSIER = path.join(__dirname, '..', '..', 'public', 'produits');
const APPLE = 'https://store.storeimages.cdn-apple.com/1/as-images.apple.com/is/';
const PHOTOS = {
  'iphone-bleu.png': APPLE + 'iphone-17-pro-finish-select-202509-6-9inch-deepblue?wid=2400&fmt=png-alpha',
  'macmini.png': APPLE + 'mac-mini-chip-unselect-202608-gallery-1?wid=1600&fmt=png-alpha',
  'imprimante.jpg': 'https://media.ldlc.com/r705/ld/products/00/06/32/15/LD0006321538.jpg',
  'rm4mini.jpg': 'https://cdn.shopify.com/s/files/1/0644/1133/6934/products/RM4M.png?v=1652275821&width=1000',
  'hs220.jpg': 'https://images.prismic.io/kasasmart/9e2de402ba39590ed0bcc7c7e7858dd8758a6077_hs220us1.0-171x118x65mm-02.jpg?fm=jpg&w=1200',
};
const MAX = 3 * 1024 * 1024;

function telecharger(url, dest) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 30000 }, res => {
      if (res.statusCode !== 200 || !/^image\/(png|jpeg)/.test(res.headers['content-type'] || '')) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      const morceaux = [];
      let taille = 0;
      res.on('data', c => {
        taille += c.length;
        if (taille > MAX) return res.destroy(new Error('image trop lourde'));
        morceaux.push(c);
      });
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('connexion coupée')));
      res.on('end', () => {
        try {
          fs.writeFileSync(dest + '.part', Buffer.concat(morceaux));
          fs.renameSync(dest + '.part', dest);
          resolve();
        } catch (e) { reject(e); }
      });
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('pas de réponse')); });
  });
}

function manquantes() { return Object.keys(PHOTOS).filter(n => !fs.existsSync(path.join(DOSSIER, n))); }

async function completer() {
  fs.mkdirSync(DOSSIER, { recursive: true });
  for (const nom of manquantes()) {
    try { await telecharger(PHOTOS[nom], path.join(DOSSIER, nom)); }
    catch (e) { console.error(`[produits] ${nom} : ${e.message}`); }
  }
  // Pas d'Internet au démarrage : on réessaie plus tard
  if (manquantes().length) setTimeout(essayer, 10 * 60 * 1000).unref();
}
function essayer() { completer().catch(e => console.error(`[produits] ${e.message}`)); }
essayer();

module.exports = {
  name: 'Photos des appareils',
  icon: '📷',
  actions: {},
  async status() { return { manquantes: manquantes() }; },
};
