// Écoute un micro (son 16 kHz, 16 bits, mono) : attend « Hey Pablo », puis garde la phrase jusqu'au silence.
// La suite de calculs vient d'openWakeWord : son -> spectre (mel) -> empreintes -> score de « hey jarvis » (0 à 1).
// openWakeWord n'a pas de modèle « Hey Pablo ». Deux juges doivent dire oui presque en même temps : un petit modèle du nom
// « Pablo » (nom.js) et la ressemblance avec la voix apprise de la maison (voix.js). Un seul des deux se trompait trop souvent :
// de loin ou avec la télé, le modèle du nom entendait « Pablo » dans des phrases ordinaires.
// Dans le silence (silence.js), rien n'est calculé. S'il y a du bruit, un petit modèle (8 fois moins cher que le reste) cherche
// d'abord une voix : la musique ou la vaisselle ne font pas tout calculer. Le son est gardé, puis repris dès qu'une voix arrive.
// « Hey Jarvis » (modèle général) sert seulement tant que « Hey Pablo » n'est pas appris.
const Voix = require('./voix');
const scoreNom = require('./nom');
const Silence = require('./silence');

const BLOC = 1280;                       // 80 ms de son à la fois
const HZ = 16000;
const MEL = 32, MEL_LONG = 76, EMP = 96, EMP_LONG = 16;
const AVANT = 1.8 * HZ;                  // son gardé avant la détection, pour que l'IA entende « Hey Pablo » aussi
const MS_BLOC = BLOC / HZ * 1000;
const IGNORER = 240;                     // ms : la fin du mot « Pablo » ne compte pas comme une phrase
const SILENCE = 720, ATTENTE = 6000, MAXIMUM = 14000, REPOS = 1500;
const VOIX_RECENTE = 1.2 * HZ;            // avant de se réveiller, on vérifie qu'une voix vient de parler là-dedans
const VOIX_MIN = 160;                    // ms de voix. Dans le silence, le bruit du micro est très amplifié et peut ressembler au mot
const ENSEMBLE = 3;                      // blocs : les deux juges n'ont pas toujours leur meilleur score au même instant
const SPECTRES = 11;                     // blocs de spectre à refaire avant la première empreinte (76 lignes, 8 par bloc, et le contexte)
const GARDES = SPECTRES + EMP_LONG;      // blocs gardés quand personne ne parle (2,2 s) : de quoi refaire tout ce que les modèles regardent
const VOIX_POSSIBLE = 0.2;               // plus bas que ce qu'il faut pour se réveiller (0,4) : dans le doute, on calcule
const SUITE = 19;                        // blocs calculés après la dernière voix (1,5 s) : le score arrive un peu après le mot
const VOLUME = 2600, GAIN_MAX = 30;      // volume visé pour la voix, et amplification maximale (quelqu'un loin du micro)

function decaler(tampon, nouveau) {
  tampon.copyWithin(0, nouveau.length);
  tampon.set(nouveau, tampon.length - nouveau.length);
}

class Ecouteur {
  // moteur : { ort, mel, empreinte, jarvis, parole } ; signaler(evenement) reçoit eveil, phrase, rien, niveau et mot
  constructor(moteur, signaler) {
    this.m = moteur;
    this.signaler = signaler;
    this.seuil = 0.3;
    this.voix = new Voix([]);
    this.juges = [];                     // les derniers avis des deux juges
    this.silence = new Silence();
    this.volume = 0;                     // du dernier bloc, sans amplification
    this.sautes = [];                    // les derniers blocs sans voix, pas encore calculés
    this.jarvis = true;                  // le modèle général « Hey Jarvis » compte aussi
    this.contexte = new Float32Array(BLOC + 480);
    this.mels = new Float32Array(MEL_LONG * MEL);
    this.empreintes = new Float32Array(EMP_LONG * EMP);
    this.recent = new Int16Array(AVANT);
    this.reste = Buffer.alloc(0);
    this.repos = REPOS;                  // les tampons sont vides au départ : on les laisse se remplir
    this.phrase = null;
    this.sourd = false;                  // Pablo parle
    this.mot = null;                     // apprentissage de la voix en cours
    this.crete = VOLUME;                 // volume récent, pour l'amplification automatique
    this.gain = 1;
    this.basX = 0; this.basY = 0;
    this.mesure = { blocs: 0, energie: 0, score: 0 };
    this.db = -100;                      // volume du micro, sans amplification
    this.vadZero();
    this.guet = this.vadNeuf();          // la recherche d'une voix, à part de celle qui suit la phrase
    this.voixReste = SUITE;
  }

  vadNeuf() {
    const zero = () => new this.m.ort.Tensor('float32', new Float32Array(128), [2, 1, 64]);
    return { h: zero(), c: zero() };
  }
  vadZero() { this.vad = this.vadNeuf(); }

  // Pablo parle : on n'écoute rien pendant ce temps.
  taire(ms) {
    this.repos = ms;
    this.sourd = true;
  }

  // quoi : 'mot' (« Hey Pablo »), 'hey' (« Hey » tout seul, à refuser) ou rien pour arrêter
  apprendre(quoi) {
    this.mot = quoi ? { quoi, parole: 0, silence: 0 } : null;
    this.phrase = null;
    this.vadZero();
  }

  async ajouter(son) {
    let b = this.reste.length ? Buffer.concat([this.reste, son]) : son;
    while (b.length >= BLOC * 2) {
      const bloc = new Int16Array(BLOC);
      for (let i = 0; i < BLOC; i++) bloc[i] = b.readInt16LE(i * 2);
      b = b.subarray(BLOC * 2);
      await this.traiter(bloc);
    }
    this.reste = Buffer.from(b);
  }

  // Enlève le grondement (sous 80 Hz environ) et ramène la voix au même volume, de près comme de loin
  amplifier(bloc) {
    const net = new Float32Array(BLOC);
    let energie = 0;
    for (let i = 0; i < BLOC; i++) {
      this.basY = 0.97 * (this.basY + bloc[i] - this.basX);
      this.basX = bloc[i];
      net[i] = this.basY;
      energie += net[i] * net[i];
    }
    this.volume = Math.sqrt(energie / BLOC);
    // La voix de Pablo, plus forte, ne doit pas baisser l'amplification pour la personne qui lui répond
    if (!this.sourd) this.crete = Math.max(this.volume, this.crete * 0.99, 1);   // baisse de moitié en 5 s
    const vise = Math.max(1, Math.min(GAIN_MAX, VOLUME / this.crete)), depart = this.gain;
    this.gain = vise;
    return Int16Array.from(net, (v, i) => Math.max(-32768, Math.min(32767, v * (depart + (vise - depart) * i / BLOC))));
  }

  async traiter(brut) {
    const bloc = this.amplifier(brut);
    const calme = this.silence.ajouter(this.volume);
    const utile = this.mot || this.phrase || (!calme && await this.voixPossible(bloc));
    const score = utile ? await this.scoreJarvis(bloc) : this.sauter(bloc);
    decaler(this.recent, bloc);
    this.mesurer(brut, score);
    if (this.mot) return this.suivreMot(bloc);
    if (this.phrase) return this.suivrePhrase(bloc);
    if (this.repos > 0) { this.repos -= MS_BLOC; return; }
    this.sourd = false;
    if (score < this.seuil) return;
    const voix = await this.voixRecente();
    if (voix < VOIX_MIN) {
      this.repos = MS_BLOC;              // on revérifie presque tout de suite, au cas où le mot n'est pas fini
      this.signaler({ type: 'faux', score, voix, db: this.db });
      return;
    }
    this.phrase = { blocs: [Int16Array.from(this.recent)], duree: 0, parole: 0, silence: 0, score,
      modele: Array.from(Voix.extraire(this.empreintes)) };
    this.vadZero();
    this.signaler({ type: 'eveil', score, voix, db: this.db });
  }

  // Il y a du bruit : est-ce que ça peut être quelqu'un qui parle, ou qui vient de parler ?
  async voixPossible(bloc) {
    if (await this.probParole(bloc, this.guet) > VOIX_POSSIBLE) this.voixReste = SUITE;
    else if (this.voixReste > 0) this.voixReste--;
    return this.voixReste > 0;
  }

  // Personne ne parle : on garde le bloc sans rien calculer
  sauter(bloc) {
    this.sautes.push(bloc);
    if (this.sautes.length > GARDES) this.sautes.shift();
    return 0;
  }

  // Une voix arrive : on refait ce que les modèles auraient vu juste avant, pour ne pas perdre le début du mot
  async rattraper() {
    const blocs = this.sautes;
    this.sautes = [];
    this.juges = [];
    // « Hey Pablo » regarde seulement les dernières empreintes, et c'est elles qui coûtent cher
    const utiles = blocs.length - (this.jarvis ? EMP_LONG : Voix.PAS);
    for (let i = Math.max(0, utiles - SPECTRES); i < blocs.length; i++) {
      await this.ajouterSpectre(blocs[i]);
      if (i >= utiles) await this.ajouterEmpreinte();
    }
  }

  async calculer(modele, data, forme) {
    const r = await modele.run({ [modele.inputNames[0]]: new this.m.ort.Tensor('float32', data.slice(), forme) });
    return r[modele.outputNames[0]].data;
  }

  async ajouterSpectre(bloc) {
    decaler(this.contexte, Float32Array.from(bloc));
    const spectre = await this.calculer(this.m.mel, this.contexte, [1, this.contexte.length]);
    decaler(this.mels, spectre.map(v => v / 10 + 2));
  }

  async ajouterEmpreinte() {
    decaler(this.empreintes, await this.calculer(this.m.empreinte, this.mels, [1, MEL_LONG, MEL, 1]));
  }

  async scoreJarvis(bloc) {
    if (this.sautes.length) await this.rattraper();
    await this.ajouterSpectre(bloc);
    await this.ajouterEmpreinte();
    if (!this.jarvis) return this.scorePablo();
    const general = (await this.calculer(this.m.jarvis, this.empreintes, [1, EMP_LONG, EMP]))[0];
    return Math.max(general, this.voix.score(this.empreintes));
  }

  // Le plus sévère des deux juges décide
  scorePablo() {
    const modele = Voix.extraire(this.empreintes);
    this.juges.push({ nom: scoreNom(modele), voix: this.voix.comparer(modele) });
    if (this.juges.length > ENSEMBLE) this.juges.shift();
    const nom = Math.max(...this.juges.map(j => j.nom));
    const voix = this.juges.map(j => j.voix).reduce((a, b) => (b.mot > a.mot ? b : a), { mot: -1, refus: 1 });
    return Math.min(nom, Voix.scorePablo(voix));
  }

  // Probabilité que quelqu'un parle (marche aussi avec de la musique derrière)
  async probParole(bloc, vad = this.vad) {
    const { ort, parole } = this.m;
    let max = 0;
    for (let i = 0; i < BLOC; i += BLOC / 2) {
      const r = await parole.run({
        input: new ort.Tensor('float32', Float32Array.from(bloc.subarray(i, i + BLOC / 2), v => v / 32768), [1, BLOC / 2]),
        sr: new ort.Tensor('int64', BigInt64Array.from([BigInt(HZ)]), []), h: vad.h, c: vad.c,
      });
      vad.h = r.hn; vad.c = r.cn;
      max = Math.max(max, r.output.data[0]);
    }
    return max;
  }

  // Combien de temps quelqu'un a parlé juste avant, en ms
  async voixRecente() {
    this.vadZero();
    let ms = 0;
    for (let i = AVANT - VOIX_RECENTE; i < AVANT; i += BLOC) {
      if (await this.probParole(this.recent.subarray(i, i + BLOC)) > 0.4) ms += MS_BLOC;
    }
    return ms;
  }

  async suivrePhrase(bloc) {
    const p = this.phrase;
    p.blocs.push(bloc);
    p.duree += MS_BLOC;
    const parle = await this.probParole(bloc) > 0.5;
    if (parle && p.duree > IGNORER) p.parole += MS_BLOC;
    p.silence = parle ? 0 : p.silence + MS_BLOC;
    const dit = p.parole >= 160;
    if (!dit && p.duree >= ATTENTE) return this.finir({ type: 'rien', score: p.score });
    if ((dit && p.silence >= SILENCE) || p.duree >= MAXIMUM) {
      this.finir({ type: 'phrase', score: p.score, modele: p.modele, son: Buffer.concat(p.blocs.map(x => Buffer.from(x.buffer))) });
    }
  }

  // Apprentissage : un mot court entouré de silence devient un modèle de la voix
  async suivreMot(bloc) {
    const m = this.mot;
    // « Hey » tout seul : on garde le moment où il ressemble le plus à « Hey Pablo », celui qui réveillait pour rien
    if (m.quoi === 'hey' && m.parole) {
      const r = this.voix.brut(this.empreintes);
      if (!(m.pire > r)) { m.pire = r; m.piege = Voix.extraire(this.empreintes); }
    }
    if (await this.probParole(bloc) > 0.5) {
      m.parole += MS_BLOC;
      m.silence = 0;
      m.fin = Voix.extraire(this.empreintes);
      return;
    }
    if (!m.parole) return;
    m.silence += MS_BLOC;
    if (m.silence < 400) return;
    // « Hey… Pablo » avec une pause : un bout bien plus court que les autres exemples n'en devient pas un
    const hey = m.quoi === 'hey', long = Math.max(m.long || 0, m.parole <= 1600 ? m.parole : 0);
    const bon = m.parole >= (hey ? 160 : Math.max(240, long * 0.6)) && m.parole <= 1600;
    this.mot = { quoi: m.quoi, parole: 0, silence: 0, long };
    if (bon) this.signaler({ type: 'mot', modele: Array.from(hey ? m.piege : m.fin) });
  }

  finir(evenement) {
    this.phrase = null;
    this.repos = REPOS;
    this.signaler(evenement);
  }

  // Une fois par seconde : volume du micro (dB) et meilleur score, pour le test d'écoute dans les Réglages
  mesurer(bloc, score) {
    const m = this.mesure;
    const energie = bloc.reduce((s, v) => s + v * v, 0) / BLOC;
    this.db = Math.round(10 * Math.log10(energie / (32768 * 32768) + 1e-10));
    m.energie = Math.max(m.energie, energie);
    m.score = Math.max(m.score, score);
    if (++m.blocs * MS_BLOC < 1000) return;
    const db = 10 * Math.log10(m.energie / (32768 * 32768) + 1e-10);
    this.signaler({ type: 'niveau', db: Math.round(db), score: m.score });
    this.mesure = { blocs: 0, energie: 0, score: 0 };
  }
}

module.exports = Ecouteur;
