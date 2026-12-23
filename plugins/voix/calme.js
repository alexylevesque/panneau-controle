// Pendant qu'on parle à Pablo, ce qui joue baisse : la chanson du réveil (Google Home) et la musique des iPhone.
// Après, tout revient au volume d'avant. Un iPhone ne connaît que « plus fort » et « moins fort » (16 crans) :
// on compte les crans enlevés, on remet les mêmes, puis on vérifie avec le volume que l'iPhone annonce.
const CRANS = 16;
const SECURITE = 60000;            // au cas où on ne saurait jamais que la conversation est finie
const VERIFIER = 4000;             // le temps que l'iPhone reçoive les crans et donne son nouveau volume

const plugin = id => (global.panneauPlugins || {})[id];
const crans = musique => Math.round((musique.volume || 0) * CRANS);

// garder(baisses) : pour remettre le volume même si le panneau redémarre au mauvais moment
module.exports = (garder, anciennes) => {
  const baisses = Object.assign({}, anciennes);   // id -> { cible, bas } : volume à remettre et volume en ce moment, en crans
  const remis = {};                // id -> { cible, quand } : tout juste remonté, le volume annoncé peut être en retard
  let minuterie = null;

  const noter = e => console.error('[voix] ' + e.message);
  const envoyer = (id, n) => n && plugin('appareils').actions.media.run({ id, cmd: n > 0 ? 'volPlus' : 'volMoins', n: Math.abs(n) });
  async function iphones() {
    const p = plugin('appareils');
    return p ? ((await p.status()).appareils || []).filter(a => a.musique && typeof a.musique.volume === 'number') : [];
  }

  async function baisserCells() {
    for (const a of await iphones()) {
      if (baisses[a.id] || !a.bluetooth || a.musique.etat !== 1) continue;
      const r = remis[a.id], cible = r && Date.now() - r.quand < VERIFIER ? r.cible : crans(a.musique);
      const bas = Math.max(1, Math.round(cible / 4));
      if (cible <= bas) continue;
      baisses[a.id] = { cible, bas };
      garder(baisses);
      await envoyer(a.id, bas - cible);
    }
  }
  async function verifier(id, cible) {
    const a = (await iphones()).find(x => x.id === id);
    if (a && !baisses[id] && remis[id] && remis[id].cible === cible) await envoyer(id, cible - crans(a.musique));
  }
  async function remonterCells() {
    for (const id of Object.keys(baisses)) {
      const { cible, bas } = baisses[id];
      delete baisses[id];
      garder(baisses);
      remis[id] = { cible, quand: Date.now() };
      await envoyer(id, cible - bas);
      setTimeout(() => verifier(id, cible).catch(noter), VERIFIER).unref();
    }
  }

  // Une chose à la fois : on ne remonte pas pendant que ça baisse encore
  let file = Promise.resolve();
  const enfiler = f => { file = file.then(f).catch(noter); };

  let calme = false;
  function baisser() {
    calme = true;
    const s = plugin('sortie');
    if (s) s.ecouter(true);
    enfiler(baisserCells);
    remonter(SECURITE);
  }
  // Remonte après « ms », sauf si la conversation continue d'ici là
  function remonter(ms) {
    if (!calme) return;
    clearTimeout(minuterie);
    minuterie = setTimeout(() => {
      calme = false;
      const s = plugin('sortie');
      if (s) s.ecouter(false);
      enfiler(remonterCells);
    }, ms);
  }
  if (Object.keys(baisses).length) setTimeout(() => { if (!calme) enfiler(remonterCells); }, 15000).unref();   // le panneau a redémarré entre les deux

  return {
    baisser, remonter,
    // Volume choisi par la personne, en crans : celui d'avant la baisse, s'il est baissé en ce moment
    crans: a => (baisses[a.id] ? baisses[a.id].cible : crans(a.musique)),
    // Change le volume ; s'il est baissé, le nouveau volume arrive quand Pablo a fini
    async regler(a, voulu) {
      const cible = Math.max(0, Math.min(CRANS, voulu));
      if (baisses[a.id]) { baisses[a.id].cible = cible; garder(baisses); return; }
      await envoyer(a.id, cible - crans(a.musique));
    },
  };
};
