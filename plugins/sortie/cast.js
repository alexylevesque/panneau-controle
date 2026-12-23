// Parle à un haut-parleur Google Home / Nest (ou un Chromecast) sur le Wi-Fi, avec le protocole Google Cast v2.
// Une connexion TLS sur le port 8009, des petits messages « protobuf » dont le contenu est du JSON.
// Le haut-parleur vient chercher lui-même le son à l'adresse qu'on lui donne.
const tls = require('tls');
const { EventEmitter } = require('events');

const NS = 'urn:x-cast:com.google.cast.';
const RECEPTEUR = 'receiver-0', MOI = 'panneau';
const LECTEUR = 'CC1AD845';            // le lecteur de base de Google, présent sur tous les appareils
const DELAI = 8000, DELAI_CONNEXION = 3000, DELAI_NOUVELLES = 1500, DELAI_SON = 3500, BATTEMENT = 5000, SILENCE_MAX = 16000;

// ---- Protobuf, juste ce qu'il faut (message CastMessage) ----
function varint(n) {
  const o = [];
  while (n > 127) { o.push((n & 127) | 128); n = Math.floor(n / 128); }
  o.push(n);
  return Buffer.from(o);
}
function champ(numero, texte) {
  const b = Buffer.from(texte, 'utf8');
  return Buffer.concat([Buffer.from([numero * 8 + 2]), varint(b.length), b]);
}
function encoder(de, vers, ns, obj) {
  const corps = Buffer.concat([Buffer.from([8, 0]), champ(2, de), champ(3, vers), champ(4, ns), Buffer.from([40, 0]), champ(6, JSON.stringify(obj))]);
  const taille = Buffer.alloc(4);
  taille.writeUInt32BE(corps.length);
  return Buffer.concat([taille, corps]);
}
function decoder(b) {
  const r = {};
  let i = 0;
  const lire = () => {
    let n = 0, f = 1, c;
    do { c = b[i++]; n += (c & 127) * f; f *= 128; } while (c > 127);
    return n;
  };
  while (i < b.length) {
    const cle = lire(), numero = cle >> 3;
    if ((cle & 7) === 0) { r[numero] = lire(); continue; }
    if ((cle & 7) !== 2) break;
    const n = lire();
    r[numero] = b.toString('utf8', i, i + n);
    i += n;
  }
  return { de: r[2], ns: r[4], texte: r[6] || '' };
}

class Occupe extends Error {}

class Cast extends EventEmitter {
  constructor() {
    super();
    this.prise = null; this.numero = 0; this.attentes = {}; this.app = null; this.media = null; this.mediaLe = 0;
    this.volume = null;            // celui de l'appareil, de 0 à 1 (null : pas encore lu)
  }

  get ouvert() { return !!this.prise; }
  // L'adresse du serveur vue par le haut-parleur : celle de la carte réseau qui lui parle
  get monAdresse() { return this.prise.localAddress.replace(/^::ffff:/, ''); }

  connecter(ip, port) {
    return new Promise((resolve, reject) => {
      // Les haut-parleurs se présentent avec un certificat fait par eux-mêmes : rien à vérifier, et on reste sur le Wi-Fi de la maison
      const s = tls.connect({ host: ip, port, rejectUnauthorized: false }); // NOSONAR
      const garde = setTimeout(() => s.destroy(new Error('Le haut-parleur ne répond pas')), DELAI_CONNEXION);
      let recu = Buffer.alloc(0), vu = Date.now(), battement = null;
      s.on('secureConnect', () => {
        clearTimeout(garde);
        this.prise = s;
        this.envoyer(RECEPTEUR, 'tp.connection', { type: 'CONNECT' });
        battement = setInterval(() => {
          if (Date.now() - vu > SILENCE_MAX) return s.destroy();
          this.envoyer(RECEPTEUR, 'tp.heartbeat', { type: 'PING' });
        }, BATTEMENT);
        resolve();
      });
      s.on('data', d => {
        vu = Date.now();
        recu = Buffer.concat([recu, d]);
        while (recu.length >= 4 && recu.length >= 4 + recu.readUInt32BE(0)) {
          const fin = 4 + recu.readUInt32BE(0);
          this.recevoir(decoder(recu.subarray(4, fin)));
          recu = recu.subarray(fin);
        }
      });
      s.on('error', reject);
      s.on('close', () => {
        clearTimeout(garde); clearInterval(battement);
        reject(new Error('Le haut-parleur a coupé la connexion'));
        if (this.prise === s) this.oublier();
      });
    });
  }

  oublier() {
    this.prise = null; this.app = null; this.media = null;
    const a = Object.values(this.attentes);
    this.attentes = {};
    a.forEach(x => x.reject(new Error('Connexion perdue avec le haut-parleur')));
    this.emit('media', null);
  }
  fermer() {
    const s = this.prise;
    if (!s) return;
    this.oublier();                // tout de suite : le prochain son ouvre une connexion neuve
    s.destroy();
  }

  envoyer(vers, ns, obj) {
    if (this.prise) this.prise.write(encoder(MOI, vers, NS + ns, obj));
  }
  demander(vers, ns, obj, delai) {
    return new Promise((resolve, reject) => {
      if (!this.prise) return reject(new Error('Pas connecté au haut-parleur'));
      const id = ++this.numero;
      const t = setTimeout(() => { delete this.attentes[id]; reject(new Error('Le haut-parleur ne répond pas')); }, delai || DELAI);
      const fin = f => v => { clearTimeout(t); f(v); };
      this.attentes[id] = { resolve: fin(resolve), reject: fin(reject) };
      this.envoyer(vers, ns, Object.assign({ requestId: id }, obj));
    });
  }

  recevoir(m) {
    let o;
    try { o = JSON.parse(m.texte); } catch (e) { return; }
    if (o.type !== 'PING' && o.type !== 'PONG') this.emit('recu', o);
    if (o.type === 'PING') return this.envoyer(m.de, 'tp.heartbeat', { type: 'PONG' });
    if (o.type === 'CLOSE' && m.de === this.app) this.perdreApp();
    if (o.type === 'RECEIVER_STATUS') this.verifierApp(o.status);
    if (o.type === 'MEDIA_STATUS' && m.de === this.app) this.noterMedia((o.status || []).slice().sort((a, b) => b.mediaSessionId - a.mediaSessionId)[0]);
    const a = this.attentes[o.requestId];
    if (!a) return;
    delete this.attentes[o.requestId];
    if (/FAILED|ERROR|CANCELLED|INVALID/.test(o.type)) a.reject(new Error('Le haut-parleur a refusé le son (' + o.type + ')'));
    else a.resolve(o);
  }
  perdreApp() { this.app = null; this.media = null; this.emit('media', null); }
  verifierApp(status) {
    if (status && status.volume && typeof status.volume.level === 'number') this.volume = status.volume.level;
    const apps = (status && status.applications) || [];
    if (this.app && !apps.some(x => x.transportId === this.app)) this.perdreApp();
  }
  noterMedia(s) {
    if (!s) { this.media = null; return this.emit('media', null); }
    if (this.media && s.mediaSessionId < this.media.mediaSessionId) return;   // la fin du son d'avant arrive parfois après le début du nouveau
    // idleReason et extendedStatus sont seulement là quand ils sont vrais : ceux d'avant ne comptent plus
    this.media = Object.assign({}, this.media && this.media.mediaSessionId === s.mediaSessionId ? this.media : {}, { idleReason: null, extendedStatus: null }, s);
    this.mediaLe = Date.now();
    this.emit('media', this.media);
  }

  // Ouvre le lecteur de base. Si une autre appli joue déjà (Spotify…), on ne la coupe pas.
  // Le lecteur se ferme parfois sans prévenir : on demande des nouvelles avant chaque son (la réponse met à jour this.app).
  async preparer() {
    const trouver = r => ((r.status && r.status.applications) || [])[0];
    let a = trouver(await this.demander(RECEPTEUR, 'receiver', { type: 'GET_STATUS' }, DELAI_NOUVELLES));
    if (this.app) return;
    if (a && a.appId !== LECTEUR && !a.isIdleScreen) throw new Occupe('Le haut-parleur joue déjà autre chose (' + (a.displayName || 'une autre appli') + ')');
    if (!a || a.appId !== LECTEUR) a = trouver(await this.demander(RECEPTEUR, 'receiver', { type: 'LAUNCH', appId: LECTEUR }));
    if (!a || a.appId !== LECTEUR) throw new Error('Le haut-parleur n\'a pas ouvert son lecteur');
    this.app = a.transportId;
    this.envoyer(this.app, 'tp.connection', { type: 'CONNECT' });
  }

  // Résout quand le son joue vraiment (ou qu'un son très court est déjà fini)
  async charger(url, type, titre, depart) {
    await this.preparer();
    const r = await this.demander(this.app, 'media', { type: 'LOAD', autoplay: true, currentTime: depart || 0,
      media: { contentId: url, contentType: type, streamType: 'BUFFERED', metadata: { metadataType: 0, title: titre } } }, DELAI_SON);
    return this.attendreLecture(r);
  }
  async allerA(t) {
    const r = await this.demander(this.app, 'media', { type: 'SEEK', mediaSessionId: this.media.mediaSessionId, currentTime: t, resumeState: 'PLAYBACK_START' });
    return this.attendreLecture(r);
  }
  attendreLecture(r) {
    const id = r.status && r.status[0] && r.status[0].mediaSessionId;
    return this.attendre(m => {
      if (!m || m.mediaSessionId !== id) throw new Error('Le son a été coupé');
      if (m.playerState === 'IDLE' && m.idleReason && m.idleReason !== 'FINISHED') throw new Error('Le haut-parleur n\'arrive pas à lire le son');
      return m.playerState === 'PLAYING' || m.idleReason === 'FINISHED';
    }, DELAI);
  }
  // « IDLE » avec extendedStatus veut dire qu'il est en train de charger le son, pas qu'il a fini
  get arrete() { return !this.media || (this.media.playerState === 'IDLE' && !this.media.extendedStatus); }
  // Attend que « verif » soit vrai pour l'état du lecteur ; une erreur dans verif arrête l'attente
  attendre(verif, delai) {
    return new Promise((resolve, reject) => {
      const fin = (f, v) => { clearTimeout(t); this.off('media', voir); f(v); };
      const voir = m => {
        try { if (verif(m)) fin(resolve); } catch (e) { fin(reject, e); }
      };
      const t = setTimeout(() => fin(reject, new Error('Le haut-parleur met trop de temps à jouer')), delai);
      this.on('media', voir);
      voir(this.media);
    });
  }
  // Fin du son en cours, peu importe la raison
  finir(delai) {
    const id = this.media && this.media.mediaSessionId;
    return this.attendre(m => !m || m.mediaSessionId !== id || this.arrete, delai).catch(() => {});
  }

  // Volume de l'appareil (celui des boutons du Google Home)
  async lireVolume() { await this.demander(RECEPTEUR, 'receiver', { type: 'GET_STATUS' }); return this.volume; }
  async reglerVolume(level) { await this.demander(RECEPTEUR, 'receiver', { type: 'SET_VOLUME', volume: { level } }); this.volume = level; }
  // Volume du son en cours seulement, par rapport à celui de l'appareil
  async volumeSon(level) {
    if (!this.app || !this.media || this.media.playerState === 'IDLE') return;
    await this.demander(this.app, 'media', { type: 'SET_VOLUME', mediaSessionId: this.media.mediaSessionId, volume: { level } });
  }

  async actualiser() {
    if (this.app) await this.demander(this.app, 'media', { type: 'GET_STATUS' });
  }
  commande(type) {
    if (!this.app || !this.media || this.media.playerState === 'IDLE') return Promise.resolve();
    return this.demander(this.app, 'media', { type, mediaSessionId: this.media.mediaSessionId });
  }
  // Où le son est rendu, en secondes, en ce moment même
  position() {
    const m = this.media;
    if (!m) return 0;
    return (m.currentTime || 0) + (m.playerState === 'PLAYING' ? (Date.now() - this.mediaLe) / 1000 : 0);
  }
}

module.exports = { Cast, Occupe, encoder, decoder };
