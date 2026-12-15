// Pont Télé : petite appli pour la Fire TV (Vega OS).
// Pont Télé v15 : parle à la Z200 (192.168.2.99) au lieu de la tablette. v14 : c'est l'écran KARAOKÉ. Le bouton « Karaoké télé » du panneau l'ouvre : elle montre la pochette
// et les paroles de la chanson qui joue sur l'iPhone, la ligne chantée allumée.
// (L'ancienne lecture des médias de Vega est gardée plus bas, éteinte : Vega la refuse aux applis maison.)
import React, {useEffect, useRef, useState} from 'react';
import {View, Text, StyleSheet, Image, Animated, Easing, useWindowDimensions} from 'react-native';
import * as KMC from '@amazon-devices/kepler-media-controls';

// Adresse du panneau (la tablette). Change-la ici si l'adresse de la tablette change.
const BASE = 'http://192.168.2.99:8080';   // NOSONAR : le panneau roule en http sur la Z200 (réseau local)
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
    const lancer = () => { tour().catch(() => {}); };
    const d = setTimeout(() => { lancer(); t = setInterval(lancer, DELAI); }, 4000);
    return () => { clearTimeout(d); if (t) clearInterval(t); };
  }, []);

}

// ---------------- Karaoké ----------------
// Même style que la page Paroles du panneau : toutes les lignes pareilles, la ligne chantée en blanc,
// les autres en gris pâle, et la liste qui glisse doucement pour garder la ligne chantée au même endroit.
// Le fond : une copie 4x4 de la pochette (faite par la tablette), étirée plein écran = dégradé de ses couleurs.
type Chanson = {joue: boolean; titre?: string; artiste?: string; album?: string; duree?: number; ecoule?: number; vitesse?: number;
  image?: string; cle?: string; fond?: string; couleur?: string};
// Les lignes pâlissent en s'éloignant de la ligne chantée (pas de coupure nette en haut et en bas)
function alpha(d: number): number {
  if (d < 0) return [0, 0.3, 0.18, 0][Math.min(3, -d)] || 0;
  return [1, 0.5, 0.4, 0.3, 0.18, 0][Math.min(5, d)] || 0;
}
function minSec(x: number): string { x = Math.max(0, Math.floor(x || 0)); return Math.floor(x / 60) + ':' + String(x % 60).padStart(2, '0'); }

// Position dans la chanson, gardée hors de l'état React (pas de redessin de tout l'écran)
type Sync = {ecoule: number; recu: number; joue: boolean; vitesse: number; duree: number};
function position(z: Sync): number {
  let p = z.ecoule + (z.joue ? (Date.now() - z.recu) / 1000 * z.vitesse : 0);
  return z.duree ? Math.min(p, z.duree) : p;
}

// Barre et temps : seuls à se redessiner, une fois par seconde
const Progres = React.memo(({sync, u}: {sync: React.MutableRefObject<Sync>; u: number}) => {
  const [, tic] = useState(0);
  useEffect(() => { const t = setInterval(() => tic(x => x + 1), 1000); return () => clearInterval(t); }, []);
  const z = sync.current, p = position(z);
  const pct = z.duree ? Math.min(100, 100 * p / z.duree) : 0;
  return (
    <View>
      <View style={[k.barre, {height: 8 * u, borderRadius: 4 * u, marginTop: 34 * u, width: 520 * u}]}>
        <View style={{height: 8 * u, borderRadius: 4 * u, backgroundColor: '#fff', width: (pct + '%') as any}} />
      </View>
      <View style={[k.temps, {width: 520 * u, marginTop: 10 * u}]}>
        <Text style={[k.tempsT, {fontSize: 22 * u}]}>{minSec(p)}</Text>
        <Text style={[k.tempsT, {fontSize: 22 * u}]}>{!z.joue ? '⏸  En pause' : z.duree ? '-' + minSec(z.duree - p) : ''}</Text>
      </View>
    </View>
  );
});

// Les paroles : redessinées seulement quand la ligne chantée change. Le glissement est fait par l'animation native.
const Paroles = React.memo(({lignes, idx, u, largeur, pos}: {lignes: [number, string][]; idx: number; u: number; largeur: number; pos: React.MutableRefObject<number[]>}) => (
  <>
    {lignes.map((l, i) => (
      <Text key={i} onLayout={e => { pos.current[i] = e.nativeEvent.layout.y + e.nativeEvent.layout.height / 2; }}
        style={[k.ligne, {fontSize: 64 * u, lineHeight: 80 * u, paddingVertical: 14 * u, width: largeur},
          i === idx ? k.on : {color: 'rgba(255,255,255,' + alpha(i - idx) + ')'}]}>
        {String(l[1] || '').trim() || '♪'}
      </Text>
    ))}
  </>
));

export const App = () => {
  useLectureMedias();
  const {width, height} = useWindowDimensions();
  const u = Math.min(width / 1920, height / 1080) || 1;   // tout est dessiné pour 1920x1080, puis mis à l'échelle
  const [ch, setCh] = useState<Chanson | null>(null);
  const [lignes, setLignes] = useState<[number, string][]>([]);
  const [texte, setTexte] = useState('');
  const [etat, setEtat] = useState('Connexion au panneau…');
  const [idx, setIdx] = useState(-1);
  const [debut, setDebut] = useState(0);
  const sync = useRef<Sync>({ecoule: 0, recu: 0, joue: false, vitesse: 1, duree: 0});
  const cle = useRef('');
  const vue = useRef('');                    // ce qui est affiché (pour ne redessiner que si ça change)
  const lignesR = useRef<[number, string][]>([]);
  const texteN = useRef(0);
  const pos = useRef<number[]>([]);          // hauteur (y) de chaque ligne de paroles
  const glisse = useRef(new Animated.Value(0)).current;
  const [zoneH, setZoneH] = useState(0);

  useEffect(() => {
    let occupe = false;
    const tour = async () => {
      if (occupe) return;
      occupe = true;
      try {
        const res = await fetch(KARAOKE, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({cle: cle.current})});
        const j = await res.json();
        const r = (j && j.result) || {joue: false};
        sync.current = {ecoule: r.ecoule || 0, recu: Date.now(), joue: !!r.joue, vitesse: r.vitesse || 1, duree: r.duree || 0};
        if (r.paroles) {
          cle.current = r.cle || '';
          pos.current = []; glisse.setValue(0);
          lignesR.current = Array.isArray(r.paroles.synchro) ? r.paroles.synchro : [];
          const t = r.paroles.instrumental && !lignesR.current.length ? '🎻  Instrumental' : String(r.paroles.texte || '');
          texteN.current = t.split('\n').filter(x => x.trim()).length;
          setLignes(lignesR.current); setTexte(t); setIdx(-1); setDebut(0);
        }
        if (!r.titre) cle.current = '';
        const v = r.titre ? [r.titre, r.artiste, r.image, r.fond, r.couleur, r.joue].join('|') : '';
        if (v !== vue.current) { vue.current = v; setCh(r.titre ? r : null); }
        setEtat('');
      } catch (e: any) {
        setEtat('Le panneau ne répond pas (' + BASE + ')');
      }
      occupe = false;
    };
    // La ligne chantée : calculée 5 fois par seconde, l'écran change seulement quand elle change
    const ligne = () => {
      const p = position(sync.current), l = lignesR.current;
      let n = -1;
      for (let i = 0; i < l.length; i++) { if (l[i][0] <= p + 0.3) n = i; else break; }
      setIdx(n);   // même valeur = React ne redessine pas
      if (!l.length && texteN.current && sync.current.duree) setDebut(Math.max(0, Math.floor(texteN.current * p / sync.current.duree) - 1));
    };
    const lancer = () => { tour().catch(() => {}); };
    lancer();
    const t = setInterval(lancer, 1000);
    const v = setInterval(ligne, 200);
    return () => { clearInterval(t); clearInterval(v); };
  }, [glisse]);

  // La ligne chantée reste un peu au-dessus du milieu, comme sur le panneau
  useEffect(() => {
    if (!zoneH) return;
    const y = pos.current[Math.max(0, idx)] || 0;
    Animated.timing(glisse, {toValue: -Math.max(0, y - zoneH * 0.38), duration: 450, easing: Easing.out(Easing.cubic), useNativeDriver: true}).start();
  }, [idx, zoneH, glisse]);

  if (!ch) {
    return (
      <View style={[k.fond, {backgroundColor: '#11152b'}]}>
        <View style={k.centre}>
          <View style={[k.rond, {width: 180 * u, height: 180 * u, borderRadius: 90 * u}]}><Text style={{fontSize: 84 * u}}>🎤</Text></View>
          <Text style={[k.videT, {fontSize: 60 * u, marginTop: 36 * u}]}>Karaoké</Text>
          <Text style={[k.videS, {fontSize: 30 * u, marginTop: 14 * u, maxWidth: 1100 * u}]}>{etat || 'Mets une chanson sur ton iPhone : les paroles vont s\'afficher ici.'}</Text>
          <Text style={[k.videP, {fontSize: 22 * u, marginTop: 60 * u}]}>Retour pour fermer</Text>
        </View>
      </View>
    );
  }
  const image = ch.image ? BASE + ch.image : '';
  const tl = !lignes.length && texte ? texte.split('\n').filter(x => x.trim()) : [];
  const P = 1100 * u;   // largeur de la colonne des paroles

  return (
    <View style={[k.fond, {backgroundColor: ch.couleur || '#1b1f3a'}]}>
      {ch.fond ? <Image source={{uri: ch.fond}} style={k.plein} resizeMode="stretch" fadeDuration={0} /> : null}
      <View style={[k.plein, {backgroundColor: 'rgba(10,12,24,0.42)'}]} />
      <View style={[k.rangee, {paddingLeft: 120 * u, paddingRight: 90 * u}]}>
        <View style={{width: 560 * u}}>
          <View style={[k.pochette, {width: 520 * u, height: 520 * u, borderRadius: 30 * u}]}>
            {image ? <Image source={{uri: image}} style={{width: 520 * u, height: 520 * u}} fadeDuration={0} /> : <Text style={{fontSize: 140 * u, opacity: 0.5}}>🎵</Text>}
          </View>
          <Text style={[k.titre, {fontSize: 46 * u, marginTop: 40 * u}]} numberOfLines={2}>{ch.titre}</Text>
          <Text style={[k.artiste, {fontSize: 30 * u, marginTop: 8 * u}]} numberOfLines={1}>{ch.artiste}</Text>
          <Progres sync={sync} u={u} />
        </View>
        <View style={[k.zone, {marginLeft: 110 * u, height: 860 * u}]} onLayout={e => setZoneH(e.nativeEvent.layout.height)}>
          {lignes.length ? (
            <Animated.View style={{transform: [{translateY: glisse}]}} renderToHardwareTextureAndroid>
              <Paroles lignes={lignes} idx={idx} u={u} largeur={P} pos={pos} />
            </Animated.View>
          ) : (
            <View style={{flex: 1, justifyContent: 'center'}}>
              {tl.length ? tl.slice(debut, debut + 7).map((x, i) => (
                <Text key={debut + i} style={[k.ligne, {fontSize: 52 * u, lineHeight: 68 * u, paddingVertical: 10 * u, width: P}, i === 1 ? k.on : k.avenir]}>{x}</Text>
              )) : <Text style={[k.ligne, k.on, {fontSize: 52 * u, width: P}]}>{texte || 'Pas de paroles trouvées pour cette chanson'}</Text>}
            </View>
          )}
        </View>
      </View>
      <Text style={[k.source, {fontSize: 18 * u, right: 60 * u, bottom: 34 * u}]}>Paroles : LRCLIB</Text>
    </View>
  );
};

const k = StyleSheet.create({
  fond: {flex: 1, overflow: 'hidden'},
  plein: {position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, width: '100%', height: '100%'},
  rangee: {flex: 1, flexDirection: 'row', alignItems: 'center'},
  pochette: {overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center'},
  titre: {color: '#fff', fontWeight: '700'},
  artiste: {color: 'rgba(255,255,255,0.72)'},
  barre: {backgroundColor: 'rgba(255,255,255,0.22)', overflow: 'hidden'},
  temps: {flexDirection: 'row', justifyContent: 'space-between'},
  tempsT: {color: 'rgba(255,255,255,0.65)'},
  zone: {flex: 1, overflow: 'hidden'},
  ligne: {fontWeight: '700'},
  on: {color: '#ffffff'},
  avenir: {color: 'rgba(255,255,255,0.38)'},
  source: {position: 'absolute', color: 'rgba(255,255,255,0.35)'},
  centre: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  rond: {backgroundColor: 'rgba(255,255,255,0.08)', alignItems: 'center', justifyContent: 'center'},
  videT: {color: '#fff', fontWeight: '700'},
  videS: {color: 'rgba(255,255,255,0.7)', textAlign: 'center'},
  videP: {color: 'rgba(255,255,255,0.35)'},
});

export default App;
