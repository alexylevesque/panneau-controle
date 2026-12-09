// Pont Télé : petite appli pour la Fire TV (Vega OS).
// Pont Télé v12 : c'est l'écran KARAOKÉ. Le bouton « Karaoké télé » du panneau l'ouvre : elle montre la pochette
// et les paroles de la chanson qui joue sur l'iPhone, la ligne chantée allumée.
// (L'ancienne lecture des médias de Vega est gardée plus bas, éteinte : Vega la refuse aux applis maison.)
import React, {useEffect, useRef, useState} from 'react';
import {View, Text, StyleSheet, Image} from 'react-native';
import * as KMC from '@amazon-devices/kepler-media-controls';

// Adresse du panneau (la tablette). Change-la ici si l'adresse de la tablette change.
const BASE = 'http://192.168.2.91:8080';
const PANNEAU = BASE + '/api/firetv/action/vega';
const KARAOKE = BASE + '/api/appareils/action/karaoke';
const DELAI = 2000;
const LIRE_MEDIAS = false;   // true : réessaie de lire ce qui joue sur la télé (bloqué par Vega pour l'instant)

const K: any = KMC;
const PS: any = K.PlaybackStatus || {};

function sec(t: any): number {
  if (t === null || t === undefined) return 0;
  if (typeof t === 'number') return t > 1e6 ? t / 1000 : t;          // nombre en ms ou en s
  return (Number(t.seconds) || 0) + (Number(t.nanoseconds) || 0) / 1e9;
}
function joue(st: any): boolean {
  if (PS.PLAYING !== undefined && st === PS.PLAYING) return true;
  const s = String(st);
  return /PLAYING/i.test(s) && !/NOT/i.test(s);
}
function enPause(st: any): boolean {
  if (PS.PAUSED !== undefined && st === PS.PAUSED) return true;
  return /PAUSED/i.test(String(st));
}
function nomPaquet(p: any): string {
  if (!p) return '';
  if (typeof p === 'string') return p;
  return p.id || p.packageId || p.name || p.value || JSON.stringify(p);
}
function premiereImage(meta: any): string {
  const a = (meta && meta.artwork) || [];
  for (let i = 0; i < a.length; i++) if (a[i] && a[i].url) return a[i].url;
  return '';
}
function court(o: any, n: number): string {
  let s = '';
  try { s = JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? String(v) : v)); } catch (e) { s = String(o); }
  return s.length > n ? s.slice(0, n) + '…' : s;
}


// Décrit un objet natif sans JSON.stringify ni Object.values (ça faisait planter Vega)
function essai(f: () => any): any { try { return f(); } catch (e) { return undefined; } }
function decrire(x: any): string {
  if (x === null || x === undefined) return String(x);
  const t = typeof x;
  if (t !== 'object' && t !== 'function') return t + ':' + String(x).slice(0, 60);
  const bouts: string[] = [];
  const cl = essai(() => Object.keys(x));
  bouts.push(cl ? 'clés(' + cl.length + ')=[' + cl.slice(0, 10).map((k: string) => k + ':' + essai(() => typeof x[k])).join(',') + ']' : 'clés=?');
  bouts.push('type=' + t);
  const ctor = essai(() => x.constructor && x.constructor.name);
  if (ctor) bouts.push('classe=' + ctor);
  bouts.push('tableau=' + Array.isArray(x));
  ['length', 'size', 'count'].forEach(k => { const v = essai(() => x[k]); if (v !== undefined) bouts.push(k + '=' + String(v)); });
  ['forEach', 'map', 'then', 'values', 'get', 'at', 'toArray'].forEach(k => { if (essai(() => typeof x[k]) === 'function') bouts.push(k + '()'); });
  if (essai(() => typeof x[Symbol.iterator]) === 'function') bouts.push('itérable');
  ['endpoints', 'clients', 'items', 'list', 'data', 'value', 'result'].forEach(k => { const v = essai(() => x[k]); if (v !== undefined) bouts.push(k + ':' + (Array.isArray(v) ? 'tableau(' + v.length + ')' : typeof v)); });
  const z = essai(() => x[0]);
  if (z !== undefined) bouts.push('[0]:' + typeof z);
  const proto = essai(() => Object.getOwnPropertyNames(Object.getPrototypeOf(x) || {}).slice(0, 15).join(','));
  if (proto) bouts.push('proto{' + proto + '}');
  return bouts.join(' ');
}
// Transforme ce que Vega renvoie en vrai tableau, en essayant les formes possibles
function enListe(x: any): any[] {
  if (!x) return [];
  if (Array.isArray(x)) return x;
  for (const k of ['endpoints', 'clients', 'items', 'list', 'data', 'value', 'result']) {
    const v = essai(() => x[k]);
    if (Array.isArray(v)) return v;
  }
  if (essai(() => typeof x[Symbol.iterator]) === 'function') { const a = essai(() => Array.from(x)); if (a) return a; }
  if (essai(() => typeof x.forEach) === 'function') { const a: any[] = []; if (essai(() => { x.forEach((v: any) => a.push(v)); return true; })) return a; }
  if (essai(() => typeof x.toArray) === 'function') { const a = essai(() => x.toArray()); if (Array.isArray(a)) return a; }
  const cles = essai(() => Object.keys(x)) || [];
  if (cles.length) {
    // une seule clé qui contient la vraie liste
    if (cles.length === 1) { const v = essai(() => x[cles[0]]); if (v && typeof v === 'object' && v !== x) { const r = enListe(v); if (r.length) return r; } }
    const vals: any[] = [];
    cles.forEach((k: string) => { const v = essai(() => x[k]); if (v && typeof v === 'object') vals.push(v); });
    if (vals.length) return vals;
  }
  const n = essai(() => x.size !== undefined ? x.size : x.count);
  const a: any[] = [];
  for (let i = 0; i < (typeof n === 'number' ? n : 50); i++) {
    const v = essai(() => (typeof x.get === 'function' ? x.get(i) : x[i]));
    if (v === undefined) break;
    a.push(v);
  }
  return a;
}

let dernierBrut = '';
// Envoie l'étape en cours au panneau : si l'appli plante, on sait où
async function ping(etape: string) {
  try { await fetch(PANNEAU, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ok: false, etape})}); } catch (e) {}
}
async function lire(loc: any) {
  await ping('liste des lecteurs');
  if (!loc || typeof loc.getMediaControlEndpoints !== 'function') throw new Error('locator sans getMediaControlEndpoints : ' + Object.getOwnPropertyNames(Object.getPrototypeOf(loc) || {}).join(','));
  let eps: any = [];
  try { eps = (await loc.getMediaControlEndpoints()) || []; }
  catch (e1: any) {
    // Plan B : on parle directement au module natif de Vega (sa réponse n'est peut-être pas un vrai tableau)
    let TM: any = null, MCC: any = null;
    try {
      TM = require('@amazon-devices/kepler-media-controls/dist/turbo-modules/KeplerMediaControlsClientTM').default;
      MCC = require('@amazon-devices/kepler-media-controls/dist/MediaControlClientAsync').MediaControlClientAsync;
    } catch (e) {}
    if (!TM || typeof TM.getMediaControlEndpoints !== 'function') {
      const noms: string[] = [];
      if (TM) { for (const k in TM) noms.push(k); try { Object.getOwnPropertyNames(TM).forEach(k => noms.push(k)); } catch (e) {} }
      throw new Error('getMediaControlEndpoints : ' + ((e1 && e1.message) || e1) + ' | module natif : ' + (TM ? noms.join(',') || '(vide)' : 'introuvable'));
    }
    await ping('natif : appel');
    const brut: any = await TM.getMediaControlEndpoints();
    dernierBrut = decrire(brut);
    // Vega renvoie parfois une réponse d'erreur au lieu de la liste
    if (brut && brut.isSuccess === false) {
      const msg = 'Vega refuse : code=' + String(brut.errorCode) + ' type=' + String(brut.errorTypes) + ' message=' + String(brut.errorMessage);
      dernierBrut = msg;
      await ping(msg);
      throw new Error(msg);
    }
    await ping('natif : ' + dernierBrut);
    await ping('natif : liste');
    const liste = enListe(brut);
    dernierBrut += ' → ' + liste.length + ' élément(s)';
    if (liste.length) dernierBrut += ' | 1er : ' + decrire(liste[0]);
    await ping('natif : ' + dernierBrut);
    eps = [];
    for (let i = 0; i < liste.length; i++) {
      const x = liste[i];
      if (x && typeof x.getSessionState === 'function') { eps.push(x); continue; }
      try { eps.push(new MCC(x)); } catch (e: any) { dernierBrut += ' | client : ' + ((e && e.message) || e); }
    }
  }
  if (!Array.isArray(eps)) eps = Array.from(eps as any);
  const vus: any[] = [];
  let choisi: any = null;
  for (let i = 0; i < eps.length; i++) {
    const ep = eps[i];
    let pkg = '';
    try { pkg = nomPaquet(ep.getEndpointPackageId()); } catch (e) {}
    let etats: any[] = [];
    await ping('lecteur ' + i + ' (' + pkg + ') : état');
    try { etats = (await ep.getSessionState()) || []; }
    catch (e: any) { vus.push({pkg, erreur: 'getSessionState : ' + (e && e.message)}); continue; }
    if (!Array.isArray(etats)) etats = etats && typeof (etats as any).length === 'number' ? Array.from(etats as any) : etats ? Object.values(etats as any) : [];
    for (let j = 0; j < etats.length; j++) {
     let etape = 'session';
     try {
      const s = etats[j] || {};
      const ps = s.playbackState || {};
      const info = s.mediaInfo || {};
      let meta: any = null;
      const id = info.mediaId !== undefined ? info.mediaId : info.id;
      etape = 'metadata';
      if (id !== undefined) { await ping('lecteur ' + i + ' : infos'); try { meta = await ep.getMetadata(id); } catch (e) {} }
      etape = 'position';
      const pos = ps.position || {};
      let ecoule = sec(pos.position !== undefined ? pos.position : pos);
      const maj = sec(pos.updatedAtTime);
      if (joue(ps.playbackStatus) && maj > 1e9) ecoule += Math.max(0, Date.now() / 1000 - maj) * (ps.playbackSpeed || 1);
      const m = meta || {};
      etape = 'résultat';
      const artistes = Array.isArray(m.artists) ? m.artists.join(', ') : m.artists ? String(m.artists) : '';
      const r = {
        app: pkg,
        joue: joue(ps.playbackStatus),
        pause: enPause(ps.playbackStatus),
        titre: m.title || info.title || '',
        sous: String(m.description || [m.album, artistes].filter(x => x && typeof x !== 'object').join(' · ') || ''),
        ecoule: Math.round(ecoule),
        duree: Math.round(sec(info.duration || m.duration || ps.duration)),
        image: premiereImage(m),
        vitesse: ps.playbackSpeed || 1,
        brut: '',
      };
      vus.push(r);
      if (!choisi || (r.joue && !choisi.joue)) choisi = r;
     } catch (e: any) {
      vus.push({app: pkg, erreur: etape + ' : ' + ((e && e.message) || e)});
     }
    }
    if (!etats.length) vus.push({app: pkg, vide: true});
  }
  return {choisi, vus, nb: eps.length};
}

// Ce que le module de Vega contient vraiment (pour le diagnostic)
function cles(): string {
  const out: string[] = [];
  Object.keys(K).forEach(k => {
    const v = K[k];
    let sous = '';
    if (v && (typeof v === 'object' || typeof v === 'function')) {
      try { sous = Object.getOwnPropertyNames(v).filter(x => !/^(length|name|prototype|caller|arguments)$/.test(x)).slice(0, 12).join(','); } catch (e) {}
    }
    out.push(k + (sous ? '{' + sous + '}' : ''));
  });
  return out.join('  ');
}
// Trouve la fonction qui donne le « locator », peu importe son nom exact
async function trouverLocator(): Promise<any> {
  const sources = [K.MediaControlComponentAsync, K.MediaControlComponent, K.default, K];
  const noms = ['makeMediaControlEndpointLocator', 'getMediaControlEndpointLocator', 'createMediaControlEndpointLocator', 'makeMediaControlEndpointLocatorAsync'];
  for (const src of sources) {
    if (!src) continue;
    for (const n of noms) if (typeof src[n] === 'function') return await src[n].call(src);
    for (const n of Object.getOwnPropertyNames(src)) {
      if (/locator/i.test(n) && typeof src[n] === 'function') return await src[n].call(src);
    }
  }
  if (typeof K.MediaControlComponentAsync === 'function') {
    const inst = new K.MediaControlComponentAsync();
    for (const n of noms) if (typeof inst[n] === 'function') return await inst[n]();
  }
  throw new Error('aucune fonction « locator » trouvée');
}

function useLectureMedias() {
  const [texte, setTexte] = useState('Démarrage… première lecture dans 4 secondes');
  const [envoi, setEnvoi] = useState('');
  const [brut, setBrut] = useState('');
  const loc = useRef<any>(null);
  const occupe = useRef(false);
  const etape = useRef('');

  useEffect(() => {
    if (!LIRE_MEDIAS) return;
    const tour = async () => {
      if (occupe.current) return;
      occupe.current = true;
      let data: any = {};
      try {
        etape.current = 'locator';
        if (!loc.current) loc.current = await trouverLocator();
        etape.current = 'lecture';
        const r = await lire(loc.current);
        data = {ok: true, nb: r.nb, ...(r.choisi || {}), brut: dernierBrut, autres: r.vus.map((v: any) => v.app + (v.erreur ? ' (' + v.erreur + ')' : v.joue ? ' ▶' : v.pause ? ' ⏸' : ''))};
        const c = r.choisi;
        setTexte(r.nb + ' lecteur(s) trouvé(s)\n' + (c ? (c.joue ? '▶ ' : c.pause ? '⏸ ' : '') + (c.titre || '(pas de titre)') + '\n' + c.app + '\n' + c.ecoule + ' s / ' + (c.duree || '?') + ' s' : 'Rien en lecture') +
          '\n\n' + r.vus.map((v: any) => '• ' + (v.app || '?') + (v.erreur ? ' : ' + v.erreur : v.vide ? ' : aucune session' : v.joue ? ' : en lecture' : v.pause ? ' : en pause' : ' : arrêté')).join('\n'));
        setBrut((dernierBrut ? 'Liste brute : ' + dernierBrut + '\n' : '') + (c ? c.brut : ''));
      } catch (e: any) {
        data = {ok: false, erreur: '[' + etape.current + '] ' + String((e && e.message) || e), pile: String((e && e.stack) || '').split('\n').slice(0, 8).join('\n'), cles: cles()};
        setTexte('Erreur ' + data.erreur);
        setBrut(data.pile + '\n\nModule : ' + data.cles);
      }
      try {
        const res = await fetch(PANNEAU, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)});
        setEnvoi('Envoyé au panneau ' + new Date().toLocaleTimeString() + ' (' + res.status + ')');
      } catch (e: any) {
        setEnvoi('Panneau injoignable : ' + String((e && e.message) || e));
      }
      occupe.current = false;
    };
    // On attend 4 s avant la première lecture : si l'appli plante après, c'est la lecture des médias
    let t: any = null;
    const d = setTimeout(() => { tour(); t = setInterval(tour, DELAI); }, 4000);
    return () => { clearTimeout(d); if (t) clearInterval(t); };
  }, []);

}

// ---------------- Karaoké ----------------
type Chanson = {joue: boolean; titre?: string; artiste?: string; album?: string; duree?: number; ecoule?: number; vitesse?: number; image?: string; cle?: string};
function minSec(x: number): string { x = Math.max(0, Math.floor(x || 0)); return Math.floor(x / 60) + ':' + String(x % 60).padStart(2, '0'); }

export const App = () => {
  useLectureMedias();
  const [ch, setCh] = useState<Chanson | null>(null);
  const [lignes, setLignes] = useState<[number, string][]>([]);
  const [texte, setTexte] = useState('');
  const [etat, setEtat] = useState('Connexion au panneau…');
  const [maintenant, setMaintenant] = useState(Date.now());
  const recu = useRef(0);
  const cle = useRef('');

  // Demande la chanson au panneau chaque seconde (les paroles seulement quand la chanson change)
  useEffect(() => {
    let occupe = false;
    const tour = async () => {
      if (occupe) return;
      occupe = true;
      try {
        const res = await fetch(KARAOKE, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({cle: cle.current})});
        const j = await res.json();
        const r = (j && j.result) || {joue: false};
        recu.current = Date.now();
        if (r.paroles) {
          cle.current = r.cle || '';
          setLignes(Array.isArray(r.paroles.synchro) ? r.paroles.synchro : []);
          setTexte(r.paroles.instrumental && !(r.paroles.synchro || []).length ? '🎻 Instrumental' : String(r.paroles.texte || ''));
        }
        if (!r.titre) cle.current = '';
        setCh(r.titre ? r : null);
        setEtat('');
      } catch (e: any) {
        setEtat('Panneau injoignable (' + BASE + ')');
      }
      occupe = false;
    };
    tour();
    const t = setInterval(tour, 1000);
    const u = setInterval(() => setMaintenant(Date.now()), 200);
    return () => { clearInterval(t); clearInterval(u); };
  }, []);

  if (!ch) {
    return (
      <View style={k.fond}>
        <View style={k.vide}>
          <Text style={k.videIcone}>🎤</Text>
          <Text style={k.videT}>Karaoké</Text>
          <Text style={k.videS}>{etat || 'Mets une chanson sur ton iPhone : les paroles vont s\'afficher ici.'}</Text>
          <Text style={k.videP}>Appuie sur Retour pour fermer</Text>
        </View>
      </View>
    );
  }

  let pos = (ch.ecoule || 0) + (ch.joue ? (maintenant - recu.current) / 1000 * (ch.vitesse || 1) : 0);
  if (ch.duree) pos = Math.min(pos, ch.duree);
  let idx = -1;
  for (let i = 0; i < lignes.length; i++) { if (lignes[i][0] <= pos + 0.25) idx = i; else break; }
  const image = ch.image ? BASE + ch.image : '';
  // 2 lignes avant, la ligne chantée, 4 après
  const vues: {t: string; d: number}[] = [];
  if (lignes.length) for (let d = -2; d <= 4; d++) { const l = lignes[idx + d]; vues.push({t: l ? (l[1] || '♪') : '', d}); }
  // Paroles sans minutage : on montre la partie qui correspond à l'avancement de la chanson
  let bout = '';
  if (!lignes.length && texte) {
    const tl = texte.split('\n').filter(x => x.trim());
    const n = ch.duree ? Math.floor(tl.length * pos / ch.duree) : 0;
    bout = tl.slice(Math.max(0, n - 1), n + 6).join('\n');
  }

  return (
    <View style={k.fond}>
      {image ? <Image source={{uri: image}} style={k.flou} blurRadius={40} resizeMode="cover" /> : null}
      <View style={k.voile} />
      <View style={k.rangee}>
        <View style={k.gauche}>
          <View style={k.pochette}>{image ? <Image source={{uri: image}} style={k.pochImg} /> : <Text style={k.pochVide}>🎵</Text>}</View>
          <Text style={k.titre} numberOfLines={2}>{ch.titre}</Text>
          <Text style={k.artiste} numberOfLines={1}>{ch.artiste}</Text>
          <View style={k.barre}><View style={[k.barreIn, {width: ((ch.duree ? Math.min(100, 100 * pos / ch.duree) : 0) + '%') as any}]} /></View>
          <View style={k.temps}><Text style={k.tempsT}>{minSec(pos)}</Text><Text style={k.tempsT}>{ch.duree ? '-' + minSec(ch.duree - pos) : ''}</Text></View>
          {!ch.joue ? <Text style={k.pause}>⏸ En pause</Text> : null}
        </View>
        <View style={k.droite}>
          {lignes.length ? vues.map((v, i) => (
            <Text key={i} numberOfLines={2} style={[k.ligne, v.d === 0 ? k.ligneOn : v.d < 0 ? k.ligneAvant : v.d === 1 ? k.ligneProche : k.ligneLoin]}>{v.t}</Text>
          )) : <Text style={k.libre}>{bout || 'Pas de paroles trouvées pour cette chanson'}</Text>}
        </View>
      </View>
      <Text style={k.source}>🎤 Karaoké · Paroles : LRCLIB</Text>
    </View>
  );
};

const k = StyleSheet.create({
  fond: {flex: 1, backgroundColor: '#0b1020', overflow: 'hidden'},
  flou: {position: 'absolute', left: -100, top: -100, right: -100, bottom: -100, opacity: 0.7},
  voile: {position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, backgroundColor: 'rgba(8,10,22,0.55)'},
  rangee: {flex: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 110},
  gauche: {width: 500},
  pochette: {width: 460, height: 460, borderRadius: 28, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.08)', alignItems: 'center', justifyContent: 'center'},
  pochImg: {width: 460, height: 460},
  pochVide: {fontSize: 120, opacity: 0.5},
  titre: {color: '#fff', fontSize: 44, fontWeight: '700', marginTop: 34},
  artiste: {color: 'rgba(255,255,255,0.7)', fontSize: 30, marginTop: 6},
  barre: {height: 8, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.2)', marginTop: 28, width: 460, overflow: 'hidden'},
  barreIn: {height: 8, backgroundColor: '#fff'},
  temps: {flexDirection: 'row', justifyContent: 'space-between', width: 460, marginTop: 8},
  tempsT: {color: 'rgba(255,255,255,0.6)', fontSize: 22},
  pause: {color: 'rgba(255,255,255,0.8)', fontSize: 26, marginTop: 16},
  droite: {flex: 1, marginLeft: 100, justifyContent: 'center'},
  ligne: {fontWeight: '700', marginVertical: 14},
  ligneAvant: {color: 'rgba(255,255,255,0.28)', fontSize: 40},
  ligneOn: {color: '#fff', fontSize: 64},
  ligneProche: {color: 'rgba(255,255,255,0.55)', fontSize: 44},
  ligneLoin: {color: 'rgba(255,255,255,0.35)', fontSize: 40},
  libre: {color: 'rgba(255,255,255,0.85)', fontSize: 40, lineHeight: 62, fontWeight: '600'},
  source: {position: 'absolute', right: 60, bottom: 36, color: 'rgba(255,255,255,0.45)', fontSize: 20},
  vide: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  videIcone: {fontSize: 120},
  videT: {color: '#fff', fontSize: 64, fontWeight: '700', marginTop: 20},
  videS: {color: 'rgba(255,255,255,0.7)', fontSize: 32, marginTop: 16, textAlign: 'center', maxWidth: 1100},
  videP: {color: 'rgba(255,255,255,0.4)', fontSize: 24, marginTop: 50},
});

const s = StyleSheet.create({
  fond: {flex: 1, backgroundColor: '#0e1224', padding: 60},
  titre: {color: '#fff', fontSize: 48, fontWeight: '700'},
  aide: {color: '#9aa3c7', fontSize: 24, marginTop: 10, marginBottom: 30},
  texte: {color: '#fff', fontSize: 30, lineHeight: 42},
  envoi: {color: '#46e39a', fontSize: 24, marginTop: 24},
  brut: {marginBottom: 20, maxHeight: 300},
  brutT: {color: '#aab3d8', fontSize: 20},
});

export default App;
