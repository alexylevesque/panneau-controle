// Le lecteur vidéo de la Fire TV, par-dessus la page de Ciné. La page garde les touches et les décisions :
// elle dit quoi jouer et quoi écrire à l'écran (voir public/cine/tele.js), et ce fichier l'exécute.
import React, {useEffect, useRef} from 'react';
import {Dimensions, StyleSheet, Text, View} from 'react-native';
import {Video} from '@amazon-devices/react-native-w3cmedia';

export type Film = {url: string; numero: number};
type Ligne = {n: string; titre?: boolean; la?: boolean; ok?: boolean};
export type Affichage = {
  on: boolean; titre: string; part: number; t1: string; t2: string; attend: boolean; boutons: Ligne[]; menu: Ligne[] | null;
};
export type Ordre = {aller?: number; jouer?: boolean};

type Props = {
  film: Film;
  affichage: Affichage | null;
  dire: (evenement: object) => void;
  brancher: (recevoir: ((ordre: Ordre) => void) | null) => void;
};

export const LecteurTele = ({film, affichage, dire, brancher}: Props) => {
  const video = useRef<any>(null);
  const dernier = useRef(0);

  useEffect(() => {
    brancher(ordre => {
      const v = video.current;
      if (!v) return;
      if (typeof ordre.aller === 'number') v.currentTime = ordre.aller;
      if (ordre.jouer === true) v.play();
      if (ordre.jouer === false) v.pause();
    });
    return () => brancher(null);
  }, [brancher]);

  const signaler = (t: string) => () => {
    const v = video.current;
    // La page n'a pas besoin de l'heure plus que deux fois par seconde
    if (t === 'timeupdate') {
      if (Date.now() - dernier.current < 450) return;
      dernier.current = Date.now();
    }
    dire({t, numero: film.numero, p: v?.currentTime || 0, d: v?.duration || 0, h: v?.videoHeight || 0, pause: !!v?.paused, code: v?.error?.code || 0});
  };

  const {width, height} = Dimensions.get('window');
  const a = affichage;
  return (
    <View style={s.plein}>
      <Video
        ref={video}
        src={film.url}
        autoplay={true}
        width={width}
        height={height}
        scalingmode="fit"
        showCaptions={false}
        onLoadedMetadata={signaler('loadedmetadata')}
        onCanPlay={signaler('canplay')}
        onPlaying={signaler('playing')}
        onPlay={signaler('play')}
        onPause={signaler('pause')}
        onWaiting={signaler('waiting')}
        onSeeked={signaler('seeked')}
        onTimeUpdate={signaler('timeupdate')}
        onEnded={signaler('ended')}
        onError={signaler('error')}
      />
      {a?.attend ? <Text style={s.attend}>Un instant…</Text> : null}
      {a?.on ? (
        <View style={s.bas}>
          <Text style={s.titre} numberOfLines={1}>{a.titre}</Text>
          <View style={s.barre}><View style={[s.rendu, {width: `${100 * a.part}%`}]} /></View>
          <View style={s.temps}><Text style={s.texte}>{a.t1}</Text><Text style={s.texte}>{a.t2}</Text></View>
          <View style={s.rang}>
            {a.boutons.map(b => <Text key={b.n} style={[s.bouton, b.la && s.la]}>{b.n}</Text>)}
          </View>
        </View>
      ) : null}
      {a?.menu ? (
        <View style={s.menu}>
          {a.menu.map((l, i) => (
            <Text key={i} style={l.titre ? s.menuTitre : [s.ligne, l.la && s.la]}>{l.n}{l.ok ? '  ✓' : ''}</Text>
          ))}
        </View>
      ) : null}
    </View>
  );
};

const CREME = '#f4ebe6';
const s = StyleSheet.create({
  plein: {position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, backgroundColor: '#000'},
  attend: {position: 'absolute', left: 0, right: 0, top: '46%', textAlign: 'center', color: CREME, fontSize: 40, zIndex: 3},
  bas: {position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 90, paddingTop: 40, paddingBottom: 56, backgroundColor: 'rgba(12,7,14,0.72)', zIndex: 3},
  titre: {color: CREME, fontSize: 56, fontWeight: '600'},
  barre: {height: 8, borderRadius: 4, marginTop: 24, backgroundColor: 'rgba(244,235,230,0.24)'},
  rendu: {height: 8, borderRadius: 4, backgroundColor: '#e08a4a'},
  temps: {flexDirection: 'row', justifyContent: 'space-between', marginTop: 14},
  texte: {color: CREME, fontSize: 26},
  rang: {flexDirection: 'row', marginTop: 22},
  bouton: {color: CREME, fontSize: 28, fontWeight: '600', marginRight: 20, paddingHorizontal: 30, paddingVertical: 18, borderRadius: 22, overflow: 'hidden', backgroundColor: 'rgba(244,235,230,0.14)'},
  la: {backgroundColor: CREME, color: '#150e18'},
  menu: {position: 'absolute', right: 0, top: 0, bottom: 0, width: 620, padding: 60, justifyContent: 'center', backgroundColor: '#150e18', zIndex: 4},
  menuTitre: {color: CREME, fontSize: 44, marginTop: 22, marginBottom: 12, marginLeft: 26},
  ligne: {color: CREME, fontSize: 30, fontWeight: '500', paddingHorizontal: 26, paddingVertical: 14, borderRadius: 18, overflow: 'hidden'},
});
