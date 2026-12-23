// Écoute un micro (son 16 kHz, 16 bits, mono) : attend « Hey Jarvis », puis garde la phrase jusqu'au silence.
// La suite de calculs vient d'openWakeWord : son -> spectre (mel) -> empreintes -> score de « hey jarvis » (0 à 1).
const BLOC = 1280;                       // 80 ms de son à la fois
const HZ = 16000;
const MEL = 32, MEL_LONG = 76, EMP = 96, EMP_LONG = 16;
const AVANT = 1.8 * HZ;                  // son gardé avant la détection, pour que l'IA entende « Hey Jarvis » aussi
const MS_BLOC = BLOC / HZ * 1000;
const IGNORER = 240;                     // ms : la fin du mot « Jarvis » ne compte pas comme une phrase
const SILENCE = 960, ATTENTE = 6000, MAXIMUM = 14000, REPOS = 1500;

function decaler(tampon, nouveau) {
  tampon.copyWithin(0, nouveau.length);
  tampon.set(nouveau, tampon.length - nouveau.length);
}

class Ecouteur {
  // moteur : { ort, mel, empreinte, jarvis, parole } ; signaler(evenement) reçoit eveil, phrase, rien et niveau
  constructor(moteur, signaler) {
    this.m = moteur;
    this.signaler = signaler;
    this.seuil = 0.3;
    this.contexte = new Float32Array(BLOC + 480);
    this.mels = new Float32Array(MEL_LONG * MEL);
    this.empreintes = new Float32Array(EMP_LONG * EMP);
    this.recent = new Int16Array(AVANT);
    this.reste = Buffer.alloc(0);
    this.repos = REPOS;                  // les tampons sont vides au départ : on les laisse se remplir
    this.phrase = null;
    this.mesure = { blocs: 0, energie: 0, score: 0 };
    this.vadZero();
  }

  vadZero() {
    const zero = () => new this.m.ort.Tensor('float32', new Float32Array(128), [2, 1, 64]);
    this.h = zero(); this.c = zero();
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

  async traiter(bloc) {
    const score = await this.scoreJarvis(bloc);
    decaler(this.recent, bloc);
    this.mesurer(bloc, score);
    if (this.phrase) return this.suivrePhrase(bloc);
    if (this.repos > 0) { this.repos -= MS_BLOC; return; }
    if (score < this.seuil) return;
    this.phrase = { blocs: [Int16Array.from(this.recent)], duree: 0, parole: 0, silence: 0, score };
    this.vadZero();
    this.signaler({ type: 'eveil', score });
  }

  async scoreJarvis(bloc) {
    const { ort, mel, empreinte, jarvis } = this.m;
    decaler(this.contexte, Float32Array.from(bloc));
    const un = async (modele, data, forme) => {
      const r = await modele.run({ [modele.inputNames[0]]: new ort.Tensor('float32', data.slice(), forme) });
      return r[modele.outputNames[0]].data;
    };
    const spectre = await un(mel, this.contexte, [1, this.contexte.length]);
    decaler(this.mels, spectre.map(v => v / 10 + 2));
    decaler(this.empreintes, await un(empreinte, this.mels, [1, MEL_LONG, MEL, 1]));
    return (await un(jarvis, this.empreintes, [1, EMP_LONG, EMP]))[0];
  }

  // Probabilité que quelqu'un parle (marche aussi avec de la musique derrière)
  async probParole(bloc) {
    const { ort, parole } = this.m;
    let max = 0;
    for (let i = 0; i < BLOC; i += BLOC / 2) {
      const r = await parole.run({
        input: new ort.Tensor('float32', Float32Array.from(bloc.subarray(i, i + BLOC / 2), v => v / 32768), [1, BLOC / 2]),
        sr: new ort.Tensor('int64', BigInt64Array.from([BigInt(HZ)]), []), h: this.h, c: this.c,
      });
      this.h = r.hn; this.c = r.cn;
      max = Math.max(max, r.output.data[0]);
    }
    return max;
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
      this.finir({ type: 'phrase', score: p.score, son: Buffer.concat(p.blocs.map(x => Buffer.from(x.buffer))) });
    }
  }

  finir(evenement) {
    this.phrase = null;
    this.repos = REPOS;
    this.signaler(evenement);
  }

  // Une fois par seconde : volume du micro (dB) et meilleur score, pour le test d'écoute dans les Réglages
  mesurer(bloc, score) {
    const m = this.mesure;
    m.energie += bloc.reduce((s, v) => s + v * v, 0) / BLOC;
    m.score = Math.max(m.score, score);
    if (++m.blocs * MS_BLOC < 1000) return;
    const db = 10 * Math.log10(m.energie / m.blocs / (32768 * 32768) + 1e-10);
    this.signaler({ type: 'niveau', db: Math.round(db), score: m.score });
    this.mesure = { blocs: 0, energie: 0, score: 0 };
  }
}

module.exports = Ecouteur;
