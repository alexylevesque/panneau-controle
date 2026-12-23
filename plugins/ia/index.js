// IA : un vrai chat dans le panneau, avec l'API gratuite de Gemini (Google).
// La clé et les conversations restent sur la tablette (ia.json, ia-convos.json : jamais dans le code).
const fs = require('fs');
const path = require('path');
const https = require('https');

const CFG = path.join(__dirname, '..', '..', 'ia.json');
const CONV = path.join(__dirname, '..', '..', 'ia-convos.json');
const [HOTE, PORT] = (process.env.IA_HOTE || 'generativelanguage.googleapis.com:443').split(':');   // IA_HOTE : pour les tests seulement
const CONSIGNE = 'Tu es l\'assistant IA d\'un panneau de contrôle à la maison, affiché sur une tablette. ' +
  'Réponds en français (Québec), de façon claire, naturelle et plutôt concise. Utilise du Markdown simple (gras, listes, blocs de code) quand ça aide.';

function lire(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return def; } }

const agent = new https.Agent({ keepAlive: true });
function requete(methode, chemin, cle, corps, delai) {
  return new Promise((resolve, reject) => {
    const data = corps ? Buffer.from(JSON.stringify(corps)) : null;
    const req = https.request({ host: HOTE, port: +PORT || 443, method: methode, path: chemin, timeout: delai || 90000, agent,
      headers: Object.assign({ 'x-goog-api-key': cle, 'User-Agent': 'panneau' }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) }, r => {
      let d = ''; r.setEncoding('utf8'); r.on('data', c => (d += c));
      r.on('end', () => {
        let j = null; try { j = JSON.parse(d); } catch (e) {}
        if (r.statusCode >= 200 && r.statusCode < 300 && j) return resolve(j);
        const e = new Error((j && j.error && j.error.message) || ('Erreur ' + r.statusCode));
        e.code = r.statusCode; e.statut = j && j.error && j.error.status; reject(e);
      });
    });
    req.on('error', reject).on('timeout', () => req.destroy(new Error('Gemini ne répond pas (délai dépassé)')));
    if (data) req.write(data);
    req.end();
  });
}

// Réponse en direct (SSE) : onTexte reçoit le texte au fur et à mesure
function requeteFlux(chemin, cle, corps, onTexte, diag) {
  diag = diag || {};
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(corps));
    const req = https.request({ host: HOTE, port: +PORT || 443, method: 'POST', path: chemin, timeout: 90000,
      headers: { 'x-goog-api-key': cle, 'User-Agent': 'panneau', 'Content-Type': 'application/json', 'Content-Length': data.length } }, r => {
      diag.reponse = Date.now() - diag.t0; diag.statut = r.statusCode;
      r.setEncoding('utf8');
      if (r.statusCode !== 200) {
        let d = '', fait = false;
        const fin = () => {
          if (fait) return; fait = true; clearTimeout(minuterie);
          let j = null; try { j = JSON.parse(d); } catch (e) {}
          if (Array.isArray(j)) j = j[0];
          const e = new Error((j && j.error && j.error.message) || d.slice(0, 200) || ('Erreur ' + r.statusCode));
          e.code = r.statusCode; reject(e);
          req.destroy();
        };
        const minuterie = setTimeout(fin, 10000);   // au cas où la fin du message d'erreur n'arrive jamais
        r.on('data', c => (d += c)); r.on('end', fin); r.on('close', fin); r.on('aborted', fin);
        return;
      }
      let tampon = '', texte = '', bloque = false;
      r.on('data', c => {
        diag.octets = (diag.octets || 0) + c.length; if (!diag.premier) diag.premier = Date.now() - diag.t0;
        tampon += c;
        let i;
        while ((i = tampon.indexOf('\n')) > -1) {
          const l = tampon.slice(0, i).trim(); tampon = tampon.slice(i + 1);
          if (l.indexOf('data:') !== 0) continue;
          let j = null; try { j = JSON.parse(l.slice(5)); } catch (e) { continue; }
          const cand = (j.candidates || [])[0];
          const morceau = cand && cand.content ? (cand.content.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('') : '';
          if ((cand && cand.finishReason === 'SAFETY') || (j.promptFeedback && j.promptFeedback.blockReason)) bloque = true;
          if (morceau) { texte += morceau; onTexte(texte); }
        }
      });
      r.on('end', () => resolve({ texte, bloque }));
      r.on('error', reject);
    });
    req.on('socket', so => so.on('connect', () => { diag.connecte = Date.now() - diag.t0; }));
    // Pas de début de réponse en 15 s : ce modèle est surchargé, on passe au suivant
    const attente = setTimeout(() => { const e = new Error('Gemini met trop de temps à répondre'); e.code = 'LENT'; reject(e); req.destroy(); }, 15000);
    req.on('response', () => clearTimeout(attente)); req.on('close', () => clearTimeout(attente));
    req.on('error', reject).on('timeout', () => req.destroy(new Error('Gemini ne répond pas (délai dépassé)')));
    req.write(data); req.end();
  });
}

function messageClair(e) {
  const m = String(e.message || e);
  if (/API key not valid|API_KEY_INVALID/i.test(m) || e.code === 401 || e.code === 403) return 'Clé Gemini refusée : vérifie-la dans les réglages de l\'IA';
  if (e.code === 429) return 'Limite gratuite de Gemini atteinte pour l\'instant, réessaie dans une minute (ou demain si c\'est la limite du jour)';
  if (e.code === 503 || e.code === 500) return 'Gemini est surchargé en ce moment, réessaie dans un instant';
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ENETUNREACH/.test(m)) return 'Pas d\'Internet sur la tablette';
  return m;
}

module.exports = () => {
  let cfg = Object.assign({ cle: '' }, lire(CFG, {}));
  let convos = lire(CONV, []);
  const saveCfg = () => { try { fs.writeFileSync(CFG, JSON.stringify(cfg)); } catch (e) {} };
  const saveConv = () => { try { fs.writeFileSync(CONV, JSON.stringify(convos)); } catch (e) {} };

  // Les modèles changent souvent : on demande à Google la liste et on prend le meilleur "flash" (gratuit)
  let modeles = [], modelesA = 0;
  async function choisirModeles(cle) {
    if (modeles.length && Date.now() - modelesA < 6 * 3600e3) return modeles;
    try {
      let tous = [], page = '';
      for (let i = 0; i < 5; i++) {
        const j = await requete('GET', '/v1beta/models?pageSize=200' + (page ? '&pageToken=' + encodeURIComponent(page) : ''), cle);
        tous = tous.concat(j.models || []); page = j.nextPageToken; if (!page) break;
      }
      const ok = tous.filter(m => (m.supportedGenerationMethods || []).indexOf('generateContent') > -1)
        .map(m => String(m.name || '').replace(/^models\//, ''))
        .map(n => { const x = n.match(/^gemini-(\d+(?:\.\d+)?)-flash(-lite)?$/); return x ? { n, v: Number.parseFloat(x[1]), lite: !!x[2] } : null; })
        .filter(Boolean)
        .sort((a, b) => (a.lite - b.lite) || (b.v - a.v));
      if (ok.length) { modeles = ok.map(x => x.n); modelesA = Date.now(); return modeles; }
    } catch (e) { if (e.code === 400 || e.code === 401 || e.code === 403) throw e; }
    return ['gemini-flash-latest', 'gemini-flash-lite-latest'];
  }
  let dernierModele = '';

  // Moins de « réflexion » = réponse beaucoup plus rapide (on l'enlève si un modèle ne comprend pas le réglage)
  let sansReglage = {}, echecs = {};
  function reflexion(m) {
    const v = Number.parseFloat((m.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1]);
    if (sansReglage[m] || !v) return undefined;
    return v >= 3 ? { thinkingLevel: 'minimal' } : { thinkingBudget: 0 };
  }
  async function demander(historique, onTexte, diag, consigne) {
    if (!cfg.cle) throw new Error('Ajoute d\'abord ta clé Gemini');
    // Le dernier modèle qui a marché passe en premier ; ceux qui viennent d'échouer passent en dernier (1 h)
    const liste = (await choisirModeles(cfg.cle)).slice(0, 6);
    const maintenant = Date.now();
    const ordre = liste.slice().sort((a, b) => ((a === dernierModele ? -2 : 0) + ((echecs[a] || 0) > maintenant - 3600e3 ? 5 : 0)) -
                                               ((b === dernierModele ? -2 : 0) + ((echecs[b] || 0) > maintenant - 3600e3 ? 5 : 0)));
    let derniere;
    for (const m of ordre) {
      for (let essai = 0; essai < 2; essai++) {
        const corps = {
          systemInstruction: { parts: [{ text: consigne || CONSIGNE }] },
          contents: historique.slice(-30).map(x => ({ role: x.r === 'model' ? 'model' : 'user', parts: [{ text: x.t }] })),
        };
        const t = reflexion(m); if (t) corps.generationConfig = { thinkingConfig: t };
        try {
          diag.modele = m; diag.t0 = Date.now(); diag.essais = (diag.essais || 0) + 1;
          const r = await requeteFlux('/v1beta/models/' + encodeURIComponent(m) + ':streamGenerateContent?alt=sse', cfg.cle, corps, onTexte, diag);
          if (r.texte) { dernierModele = m; delete echecs[m]; return { texte: r.texte, modele: m }; }
          throw new Error(r.bloque ? 'Gemini a refusé de répondre à ce message' : 'Gemini n\'a rien répondu');
        } catch (e) {
          derniere = e;
          (diag.erreurs = diag.erreurs || []).push(m + ' : ' + (e.code || '') + ' ' + String(e.message).slice(0, 220));
          if (e.code === 400 && t && /think/i.test(e.message)) { sansReglage[m] = true; continue; }   // réglage refusé : on réessaie sans
          break;
        }
      }
      // Ce modèle a échoué : on le met de côté (1 h, ou 24 h s'il refuse carrément la demande) et on essaie le suivant
      echecs[m] = Date.now() + (derniere.code === 400 || derniere.code === 403 || derniere.code === 404 ? 23 * 3600e3 : 0);
      if (derniere.code === 401 || /API key/i.test(derniere.message)) break;   // clé refusée : inutile d'essayer les autres
    }
    throw new Error(messageClair(derniere));
  }

  // Pour les autres sections (ex. réponses proposées aux messages de l'iPhone) : une question, une réponse
  global.panneauGemini = (texte, consigne) => demander([{ r: 'user', t: String(texte) }], () => {}, {}, consigne).then(r => r.texte);
  global.panneauGeminiPret = () => !!cfg.cle;

  // ---- Jarvis (plugin voix) : réponse en JSON d'après un schéma, avec du texte et du son, le plus vite possible ----
  // Les modèles « lite » répondent le plus vite. Si le premier traîne, un autre part en parallèle : le premier qui répond gagne.
  const RELAIS = 2000, DELAI_JSON = 12000;
  let rapide = '';                 // le dernier modèle qui a gagné
  async function modelesRapides() {
    const liste = await choisirModeles(cfg.cle).catch(e => { throw new Error(messageClair(e)); });
    const rang = m => (m === rapide ? -2 : 0) + (/lite/.test(m) ? 0 : 1) + ((echecs[m] || 0) > Date.now() - 3600e3 ? 10 : 0);
    return liste.slice().sort((a, b) => rang(a) - rang(b)).slice(0, 4);
  }
  async function demanderJson(m, parts, consigne, schema) {
    const corps = { systemInstruction: { parts: [{ text: consigne }] }, contents: [{ role: 'user', parts }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.2 } };
    const t = reflexion(m); if (t) corps.generationConfig.thinkingConfig = t;
    const chemin = '/v1beta/models/' + encodeURIComponent(m) + ':generateContent';
    let j;
    try { j = await requete('POST', chemin, cfg.cle, corps, DELAI_JSON); } catch (e) {
      if (!(e.code === 400 && t && /think/i.test(e.message))) throw e;
      sansReglage[m] = true;       // réglage refusé par ce modèle : on réessaie sans
      delete corps.generationConfig.thinkingConfig;
      j = await requete('POST', chemin, cfg.cle, corps, DELAI_JSON);
    }
    const c = (j.candidates || [])[0];
    const contenu = (c && c.content && c.content.parts) || [];
    return { json: JSON.parse(contenu.filter(p => !p.thought && p.text).map(p => p.text).join('')), modele: m };
  }
  function course(liste, demande) {
    return new Promise((resolve, reject) => {
      let i = 0, actifs = 0, fini = false, relais = null;
      const suivant = () => {
        clearTimeout(relais);
        if (fini || i >= liste.length) return;
        const m = liste[i++];
        actifs++;
        relais = setTimeout(suivant, RELAIS);
        demande(m).then(r => {
          if (fini) return;
          fini = true; clearTimeout(relais); rapide = m; delete echecs[m];
          resolve(r);
        }, e => {
          actifs--;
          if (fini) return;
          echecs[m] = Date.now();
          const cleRefusee = e.code === 401 || /API key/i.test(e.message);
          if (cleRefusee || (i >= liste.length && !actifs)) { fini = true; clearTimeout(relais); reject(e); } else suivant();
        });
      };
      suivant();
    });
  }
  global.panneauGeminiJson = async (parts, consigne, schema) => {
    if (!cfg.cle) throw new Error('Ajoute d\'abord ta clé Gemini');
    try { return await course(await modelesRapides(), m => demanderJson(m, parts, consigne, schema)); } catch (e) {
      throw new Error(e instanceof SyntaxError ? 'Gemini a mal répondu, réessaie' : messageClair(e));
    }
  };
  // Ouvre la connexion vers Google d'avance (gardée ouverte par l'agent), pour ne pas attendre au moment de demander
  global.panneauGeminiReveil = () => {
    if (cfg.cle) requete('GET', '/v1beta/models?pageSize=1', cfg.cle, null, 5000).catch(() => null);
  };

  const flux = {};   // réponses en cours, par conversation
  const resumeConv = c => ({ id: c.id, titre: c.titre, maj: c.maj, n: c.messages.length });

  return {
    name: 'IA',
    icon: '✨',
    actions: {
      cle: { label: 'Clé Gemini', run: async ({ cle }) => {
        cle = String(cle || '').trim();
        if (!cle) throw new Error('Colle ta clé Gemini');
        modeles = [];
        try { await choisirModeles(cle); } catch (e) { throw new Error(messageClair(e)); }
        cfg.cle = cle; saveCfg(); return 'OK';
      } },
      liste: { label: 'Conversations', run: async () => convos.map(resumeConv) },
      lire: { label: 'Lire une conversation', run: async ({ id }) => {
        const c = convos.find(x => x.id === id); if (!c) throw new Error('Conversation introuvable');
        return c;
      } },
      // La réponse arrive en direct : « envoyer » part la demande, « suite » donne le texte reçu jusqu'ici
      envoyer: { label: 'Envoyer un message', run: async ({ id, texte }) => {
        texte = String(texte || '').trim().slice(0, 8000);
        if (!texte) throw new Error('Message vide');
        if (!cfg.cle) throw new Error('Ajoute d\'abord ta clé Gemini');
        let c = id && convos.find(x => x.id === id);
        if (!c) {   // nouvelle conversation créée automatiquement, titrée avec le début du message
          const t = texte.replace(/\s+/g, ' ');
          const debut = t.slice(0, 46), coupe = debut.lastIndexOf(' ');   // on coupe au dernier mot complet
          c = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), titre: t.length > 48 ? (coupe > 0 ? debut.slice(0, coupe) : debut) + '…' : t, cree: Date.now(), messages: [] };
        }
        if (flux[c.id] && !flux[c.id].fini) throw new Error('Gemini répond déjà dans cette conversation');
        const f = flux[c.id] = { texte: '', fini: false, erreur: '', modele: '', titre: c.titre, d: Date.now(), diag: {} };
        const essai = c.messages.concat([{ r: 'user', t: texte, d: Date.now() }]);
        demander(essai, t => { f.texte = t; }, f.diag).then(rep => {   // si Gemini échoue, rien n'est sauvegardé : on peut renvoyer
          c.messages = essai.concat([{ r: 'model', t: rep.texte, d: Date.now() }]);
          c.maj = Date.now();
          convos = [c].concat(convos.filter(x => x.id !== c.id)).slice(0, 100);
          saveConv();
          f.texte = rep.texte; f.modele = rep.modele; f.fini = true;
        }, e => { if (!f.fini) { f.erreur = e.message; f.fini = true; } });
        setTimeout(() => { if (!f.fini) { f.erreur = 'Gemini ne répond pas, réessaie'; f.fini = true; } }, 120000);
        return { id: c.id, titre: c.titre };
      } },
      suite: { label: 'Suite de la réponse', run: async ({ id }) => {
        const f = flux[id]; if (!f) throw new Error('Aucune réponse en cours');
        if (f.fini) delete flux[id];
        return { texte: f.texte, fini: f.fini, erreur: f.erreur, modele: f.modele, diag: Object.assign({ depuis: Date.now() - f.d }, f.diag, { t0: undefined }) };
      } },
      supprimer: { label: 'Supprimer une conversation', run: async ({ id }) => {
        convos = convos.filter(x => x.id !== id); saveConv(); return 'OK';
      } },
    },
    async status() {
      return { cle: !!cfg.cle, modele: dernierModele || modeles[0] || '' };
    },
  };
};
