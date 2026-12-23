// Une phrase WAV en MP3 (ffmpeg, déjà sur le serveur pour les vidéos) : le Google Home refuse parfois nos WAV (erreur 102).
const { spawn } = require('child_process');
const commande = require('../../outils/commande');

const DELAI = 5000;

function enMp3(wav) {
  return new Promise((resolve, reject) => {
    const p = spawn(commande('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0', '-c:a', 'libmp3lame', '-b:a', '64k', '-f', 'mp3', 'pipe:1'], { timeout: DELAI });
    const l = [];
    p.stdout.on('data', d => l.push(d));
    p.stderr.resume();
    p.stdin.on('error', () => { /* ffmpeg s'est arrêté : « close » le dit */ });
    p.on('error', reject);
    p.on('close', code => (code === 0 && l.length ? resolve(Buffer.concat(l)) : reject(new Error('Le son n\'a pas pu être mis en MP3'))));
    p.stdin.end(wav);
  });
}

module.exports = enMp3;
