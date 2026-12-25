// La caméra USB branchée dans la tour : trouve la caméra, et fait rouler ffmpeg qui sort 5 petites images en gris
// par seconde (pour détecter) et une vraie image par seconde (pour la page). Tout reste en mémoire : rien n'est
// enregistré sur le disque, et le micro de la caméra n'est jamais ouvert.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const commande = require('../../outils/commande');
const { LARG, HAUT } = require('./vision');

const SYS = '/sys/class/video4linux';
const TAILLE = LARG * HAUT;
const SILENCE = 15000;      // plus d'image depuis ce temps-là : ffmpeg est relancé
const PAUSE = 5000;         // avant de réessayer
const JPEG_MAX = 4e6;
const FIN_JPEG = Buffer.from([0xff, 0xd9]);

function lire(f) { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return ''; } }

// Une caméra crée souvent deux /dev/video : seul l'index 0 donne des images
function trouver() {
  let l = [];
  try { l = fs.readdirSync(SYS); } catch (e) { return null; }
  const numero = n => Number(n.replace(/\D/g, ''));
  const nom = l.filter(n => /^video\d+$/.test(n) && lire(path.join(SYS, n, 'index')) === '0').sort((a, b) => numero(a) - numero(b))[0];
  return nom ? { chemin: '/dev/' + nom, nom: lire(path.join(SYS, nom, 'name')).split(':')[0] || 'Caméra' } : null;
}

// entree : arguments ffmpeg à la place de la caméra USB (pour essayer sans caméra)
function camera(surImage, entree) {
  const etat = { etat: 'cherche', nom: '', erreur: '' };   // cherche, absente, interdit, erreur, marche
  let jpeg = null, processus = null, derniere = 0;

  function lancer(args) {
    const p = processus = spawn(commande('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args,
      '-map', '0:v:0', '-vf', 'fps=5,scale=' + LARG + ':' + HAUT + ':flags=area,format=gray', '-f', 'rawvideo', '-flush_packets', '1', 'pipe:1',
      '-map', '0:v:0', '-vf', 'fps=1,scale=640:-2', '-c:v', 'mjpeg', '-q:v', '6', '-f', 'image2pipe', '-flush_packets', '1', 'pipe:3',
    ], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
    try { os.setPriority(p.pid, 5); } catch (e) { /* pas démarré : « error » suit */ }
    derniere = Date.now();
    let gris = Buffer.alloc(0), photo = Buffer.alloc(0), erreur = '';
    p.stdout.on('data', c => {
      gris = Buffer.concat([gris, c]);
      while (gris.length >= TAILLE) {
        const img = gris.subarray(0, TAILLE);
        gris = gris.subarray(TAILLE);
        derniere = Date.now(); etat.etat = 'marche'; etat.erreur = '';
        surImage(img);
      }
    });
    p.stdio[3].on('data', c => {
      photo = Buffer.concat([photo, c]);
      const fin = photo.lastIndexOf(FIN_JPEG);
      if (fin > -1) {
        const debut = photo.lastIndexOf(FIN_JPEG, fin - 1);
        jpeg = Buffer.from(photo.subarray(debut > -1 ? debut + 2 : 0, fin + 2));
        photo = photo.subarray(fin + 2);
      } else if (photo.length > JPEG_MAX) photo = Buffer.alloc(0);
    });
    p.stderr.on('data', c => { erreur = (erreur + c).slice(-400); });
    const fin = e => {
      if (processus !== p) return;
      processus = null; jpeg = null;
      etat.etat = 'erreur'; etat.erreur = (e && e.message) || erreur.trim().split('\n').pop() || 'La caméra s\'est arrêtée';
      console.error('[porte] ' + etat.erreur);
      setTimeout(demarrer, PAUSE);
    };
    p.on('error', fin);
    p.on('close', () => fin());
  }

  function demarrer() {
    if (entree) return lancer(entree);
    const c = trouver();
    etat.nom = c ? c.nom : '';
    if (c) {
      try { fs.accessSync(c.chemin, fs.constants.R_OK | fs.constants.W_OK); } catch (e) { etat.etat = 'interdit'; setTimeout(demarrer, PAUSE); return; }
      lancer(['-f', 'v4l2', '-video_size', '640x480', '-i', c.chemin]);
    } else { etat.etat = 'absente'; setTimeout(demarrer, PAUSE); }
  }

  setInterval(() => { if (processus && Date.now() - derniere > SILENCE) processus.kill('SIGKILL'); }, PAUSE);
  demarrer();
  return { etat, image: () => jpeg };
}

module.exports = camera;
