/* Un DVD a 480 lignes et la télé en a bien plus. La page de la télé agrandit l'image simplement, et on voit des carrés.
   Ici, la carte graphique l'agrandit avec une courbe plus douce et redonne un peu de netteté aux contours.
   Si la télé n'est pas capable, on enlève notre image : celle de la télé joue toujours en dessous. */
(() => {
  'use strict';
  const SOMMET = 'attribute vec2 p; varying vec2 v; void main() { v = vec2(p.x, 1.0 - p.y); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }';
  const COULEUR = `
    precision highp float;
    varying vec2 v;
    uniform sampler2D film;
    uniform vec2 taille;
    vec3 lire(float x, float y) { return texture2D(film, vec2(x, y) / taille).rgb; }
    void main() {
      // Courbe de Catmull-Rom, en 5 lectures
      vec2 p = v * taille, c = floor(p - 0.5) + 0.5, f = p - c;
      vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
      vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f), w = w1 + w2;
      vec2 a = c - 1.0, m = c + w2 / w, b = c + 2.0;
      vec3 haut = lire(m.x, a.y), gauche = lire(a.x, m.y), ici = lire(m.x, m.y), droite = lire(b.x, m.y), bas = lire(m.x, b.y);
      vec4 k = vec4(w.x * w0.y, w0.x * w.y, w3.x * w.y, w.x * w3.y);
      float kIci = w.x * w.y;
      vec3 x = (haut * k.x + gauche * k.y + droite * k.z + bas * k.w + ici * kIci) / (k.x + k.y + k.z + k.w + kIci);
      // Netteté sur les contours seulement : sur un fond uni, elle ferait ressortir les carrés du DVD
      vec3 ecart = x - (haut + gauche + droite + bas) * 0.25;
      float force = 0.45 * smoothstep(0.02, 0.10, abs(dot(ecart, vec3(0.299, 0.587, 0.114))));
      vec3 bon = clamp(x + ecart * force, min(ici, min(min(haut, bas), min(gauche, droite))), max(ici, max(max(haut, bas), max(gauche, droite))));
      gl_FragColor = vec4(bon, 1.0);
    }`;

  function programme(gl) {
    const prog = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, SOMMET], [gl.FRAGMENT_SHADER, COULEUR]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, code); gl.compileShader(s); gl.attachShader(prog, s);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('image : ' + gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [nom, valeur] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, nom, valeur);
    return prog;
  }

  // Rend une fonction qui arrête tout, ou null si la télé n'a pas ce qu'il faut. « lache » est appelée si on doit abandonner.
  window.agrandirImage = (video, lache) => {
    if (!video.requestVideoFrameCallback) return null;
    const toile = document.createElement('canvas');
    const gl = toile.getContext('webgl', { alpha: false, antialias: false, depth: false });
    if (!gl) return null;
    let prog;
    try { prog = programme(gl); } catch (error) { console.warn(error); return null; }
    const taille = gl.getUniformLocation(prog, 'taille');
    let fini = false, demande = 0, vue = false, depart = null, lentes = 0;

    function arreter() {
      if (fini) return;
      fini = true;
      video.cancelVideoFrameCallback(demande);
      video.removeEventListener('seeking', recompter);
      toile.remove();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    function abandonner(raison) {
      if (fini) return;
      console.warn('image normale : ' + raison);
      arreter();
      lache();
    }
    function recompter() { depart = null; }

    function ajuster() {
      const l = video.videoWidth, h = video.videoHeight;
      const echelle = Math.min(innerWidth / l, innerHeight / h) * Math.min(devicePixelRatio || 1, 1920 / innerWidth);
      const x = Math.round(l * echelle), y = Math.round(h * echelle);
      if (toile.width === x && toile.height === y) return;
      toile.width = x; toile.height = y;
      gl.viewport(0, 0, x, y);
      gl.uniform2f(taille, l, h);
    }
    // Certaines télés rendent une image noire à la page : on attend d'avoir vu une vraie image avant de couvrir la leur
    function verifier() {
      const ligne = new Uint8Array(toile.width * 4);
      gl.readPixels(0, toile.height >> 1, toile.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, ligne);
      vue = ligne.some((x, i) => i % 4 < 3 && x > 24);
      if (vue) video.after(toile);
    }
    // Trop d'images sautées pendant 8 secondes : le film passe avant la netteté
    function mesurer(t, info) {
      const q = video.getVideoPlaybackQuality();
      if (!depart || video.paused) { depart = { t, images: info.presentedFrames, perdues: q.droppedVideoFrames, faites: 0 }; return; }
      depart.faites++;
      if (t - depart.t < 4000) return;
      const passees = info.presentedFrames - depart.images, perdues = q.droppedVideoFrames - depart.perdues;
      const manque = (passees - depart.faites + perdues) / Math.max(1, passees + perdues);
      lentes = manque > 0.15 ? lentes + 1 : 0;
      depart = null;
      if (lentes >= 2) abandonner('trop lent');
    }
    function dessiner(t, info) {
      if (fini) return;
      try {
        ajuster();
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (!vue) verifier();
      } catch (error) { abandonner(error.message); return; }
      mesurer(t, info);
      if (!fini) demande = video.requestVideoFrameCallback(dessiner);
    }
    toile.addEventListener('webglcontextlost', () => abandonner('la carte graphique a lâché'));
    video.addEventListener('seeking', recompter);
    demande = video.requestVideoFrameCallback(dessiner);
    return arreter;
  };
})();
