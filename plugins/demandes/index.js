// Musique des invités : on scanne le QR de la tablette, et de son cell on ajoute la prochaine chanson
// (ou on passe à la suivante, si Alexy le permet). Alexy a sa propre adresse, avec tout permis.
//
// La musique joue sur l'iPhone (Deezer), contrôlé en Bluetooth par le pont : lecture, pause, suivant, volume.
// Le Bluetooth d'Apple ne permet PAS de choisir une chanson précise. Alors les demandes forment une liste
// « À venir » : vers la fin de la chanson, l'iPhone reçoit un avis (Pushover) qui ouvre la prochaine dans Deezer,
// et dès qu'elle joue, elle sort toute seule de la liste.
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

const FICHIER = path.join(__dirname, '..', '..', 'demandes.json');

module.exports = () => {
  let d = {};
  try { d = JSON.parse(fs.readFileSync(FICHIER, 'utf8')); } catch (e) {}
  d.reglages = Object.assign({ actif: true, ajouter: true, passer: false, max: 2, avertir: false }, d.reglages || {});
  d.file = d.file || [];
  if (!d.cle) d.cle = crypto.randomBytes(9).toString('hex');
  function save() { try { fs.writeFileSync(FICHIER, JSON.stringify(d)); } catch (e) {} }
  save();

  function proprio(p) { return !!p && String(p.cle || '') === d.cle; }
  function invite(p) { return String((p && p.invite) || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 24); }
  function nom(p) { return String((p && p.nom) || '').replace(/[<>]/g, '').trim().slice(0, 20) || 'Un ami'; }

  // « Blinding Lights (Remastered) - feat. X » → « blinding lights »
  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/\(.*?\)|\[.*?\]/g, '').replace(/ - .*$/, '').replace(/\b(feat|ft)\..*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function pareil(m, c) {
    const a = norm(m.titre), b = norm(c.titre);
    if (!a || !b) return false;
    const titreOk = a === b || (a.length > 3 && b.length > 3 && (a.indexOf(b) === 0 || b.indexOf(a) === 0));
    const art = norm(c.artiste).split(' ')[0];
    return titreOk && (!art || norm(m.artiste).indexOf(art) >= 0);
  }

  function actuelle() { return global.panneauMusique ? global.panneauMusique() : null; }

  // Toutes les 3 s : la chanson demandée joue ? on l'enlève de la liste. Fin de chanson ? on avertit l'iPhone.
  let avertiPour = '';
  setInterval(() => {
    const c = actuelle(); if (!c) return;
    const m = c.musique;
    const avant = d.file.length;
    d.file = d.file.filter(x => !pareil(m, x));
    if (d.file.length !== avant) { d.dernier = { titre: m.titre, t: Date.now() }; save(); }
    const cle = m.titre + '|' + m.artiste;
    const reste = m.duree ? m.duree - (m.ecoule || 0) : 999;
    if (d.reglages.avertir && d.file.length && m.etat === 1 && reste < 35 && avertiPour !== cle && global.panneauAvertirPret && global.panneauAvertirPret()) {
      avertiPour = cle;
      const s = d.file[0];
      global.panneauAvertir(c.qui, {
        title: '🎵 Prochaine chanson', message: '« ' + s.titre + ' » de ' + s.artiste + ', demandée par ' + s.qui + '. Touche pour l\'ouvrir dans Deezer.',
        url: 'https://www.deezer.com/track/' + s.id, url_title: 'Ouvrir dans Deezer', sound: 'none',
      }).catch(e => console.log('[demandes] ' + e.message));
    }
  }, 3000);

  function chercher(q) {
    return new Promise(resolve => {
      https.get({ host: 'api.deezer.com', path: '/search?limit=12&q=' + encodeURIComponent(q), timeout: 8000 }, res => {
        let out = ''; res.on('data', c => (out += c));
        res.on('end', () => {
          let j = null; try { j = JSON.parse(out); } catch (e) {}
          resolve(((j && j.data) || []).filter(t => t.readable !== false).slice(0, 10).map(t => ({
            id: t.id, titre: t.title_short || t.title, artiste: (t.artist && t.artist.name) || '', duree: t.duration,
            image: (t.album && (t.album.cover_medium || t.album.cover)) || '',
          })));
        });
      }).on('error', () => resolve(null)).on('timeout', function () { this.destroy(); });
    });
  }

  function etat(p) {
    const c = actuelle(), moi = invite(p), chef = proprio(p);
    const m = c && c.musique;
    const r = d.reglages;
    const miens = d.file.filter(x => x.invite && x.invite === moi).length;
    return {
      proprio: chef, actif: r.actif || chef,
      reglages: { ajouter: r.ajouter, passer: r.passer, max: r.max, avertir: r.avertir, actif: r.actif },
      reste: chef || !r.max ? -1 : Math.max(0, r.max - miens),
      joue: m ? { titre: m.titre, artiste: m.artiste || '', image: m.image || '', etat: m.etat, ecoule: m.ecoule || 0, duree: m.duree || 0, volume: m.volume || 0, joueur: m.joueur || '', qui: c.nom || '' } : null,
      file: d.file.map(x => ({ id: x.id, titre: x.titre, artiste: x.artiste, image: x.image, qui: x.qui, moi: !!moi && x.invite === moi, proprio: !!x.proprio, cle: x.cle })),
    };
  }

  function verifier(p) { if (!proprio(p)) throw new Error('Seulement le cell d\'Alexy peut faire ça'); }

  return {
    name: 'Musique des invités',
    icon: '🎵',
    publiques: ['etat', 'chercher', 'ajouter', 'commande', 'gerer', 'reglages'],
    actions: {
      etat: { label: 'État', run: async (p) => etat(p) },
      chercher: { label: 'Chercher', run: async (p) => {
        const q = String(p.q || '').trim().slice(0, 80);
        if (!q) return [];
        const l = await chercher(q);
        if (!l) throw new Error('Deezer ne répond pas, réessaie');
        return l;
      } },
      ajouter: { label: 'Ajouter', run: async (p) => {
        const chef = proprio(p), r = d.reglages, moi = invite(p);
        if (!chef && !r.actif) throw new Error('Alexy a fermé les demandes pour l\'instant');
        if (!chef && !r.ajouter) throw new Error('Alexy a bloqué l\'ajout de chansons');
        if (!chef && !moi) throw new Error('Recharge la page');
        const s = p.chanson || {};
        const id = +s.id; if (!id) throw new Error('Chanson inconnue');
        if (d.file.some(x => x.id === id)) throw new Error('Elle est déjà dans la liste');
        if (!chef && r.max && d.file.filter(x => x.invite === moi).length >= r.max) throw new Error('Tu as déjà ' + r.max + ' chansons dans la liste. Attends qu\'une joue.');
        if (d.file.length >= 30) throw new Error('La liste est pleine');
        d.file.push({ id, titre: String(s.titre || '').slice(0, 120), artiste: String(s.artiste || '').slice(0, 80),
          image: /^https:\/\/[a-z0-9.-]*dzcdn\.net\//.test(String(s.image || '')) ? String(s.image) : '',
          qui: chef ? 'Alexy' : nom(p), invite: chef ? '' : moi, proprio: chef, cle: crypto.randomBytes(4).toString('hex'), t: Date.now() });
        save();
        return etat(p);
      } },
      // Boutons de la musique : les invités peuvent seulement passer (si permis)
      commande: { label: 'Commande', run: async (p) => {
        const chef = proprio(p), cmd = String(p.cmd || '');
        if (!chef) {
          if (cmd !== 'suivant') throw new Error('Seulement Alexy peut faire ça');
          if (!d.reglages.actif || !d.reglages.passer) throw new Error('Alexy a bloqué « Passer »');
        }
        if (['precedent', 'basculer', 'suivant', 'volPlus', 'volMoins'].indexOf(cmd) < 0) throw new Error('Commande inconnue');
        const c = actuelle(); if (!c) throw new Error('Rien ne joue en ce moment');
        await global.panneauMedia(c.qui, cmd, p.n);
        return etat(p);
      } },
      // Seulement Alexy : enlever, mettre en premier, vider
      gerer: { label: 'Gérer la liste', run: async (p) => {
        const quoi = String(p.quoi || ''), k = String(p.k || '');
        const moi = invite(p);
        const i = d.file.findIndex(x => x.cle === k);
        // un ami peut enlever sa propre chanson
        if (quoi === 'enlever' && i >= 0 && moi && d.file[i].invite === moi) { d.file.splice(i, 1); save(); return etat(p); }
        verifier(p);
        if (quoi === 'vider') d.file = [];
        else if (i < 0) throw new Error('Déjà jouée ou enlevée');
        else if (quoi === 'enlever') d.file.splice(i, 1);
        else if (quoi === 'monter') d.file.unshift(d.file.splice(i, 1)[0]);
        save();
        return etat(p);
      } },
      reglages: { label: 'Réglages', run: async (p) => {
        verifier(p);
        const r = d.reglages;
        ['actif', 'ajouter', 'passer', 'avertir'].forEach(k => { if (p[k] !== undefined) r[k] = !!p[k]; });
        if (p.max !== undefined) r.max = Math.max(0, Math.min(10, Math.round(+p.max || 0)));
        save();
        return etat(p);
      } },
    },
    // Pour la tablette (avec le jeton) : la clé d'Alexy et l'adresse à mettre dans les QR
    async status() {
      let ip = '';
      try {
        const nets = require('os').networkInterfaces();
        const ips = [].concat.apply([], Object.keys(nets).map(k => nets[k])).filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
        ip = ips.find(a => /^192\.168\./.test(a)) || ips[0] || '';
      } catch (e) {}
      const base = ip ? 'http://' + ip + ':' + (global.panneauPort || 8080) : '';
      return Object.assign(etat({ cle: d.cle }), { cle: d.cle, lienInvite: base + '/musique', lienProprio: base + '/musique?cle=' + d.cle, avertirPret: !!(global.panneauAvertirPret && global.panneauAvertirPret()), dernier: d.dernier || null });
    },
  };
};
