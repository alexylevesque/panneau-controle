// Ciné : l'app de films sur la Fire TV (Vega OS). C'est une fenêtre plein écran sur la page /cine/ du panneau (Z200).
// Tout le reste (affiches, lecteur, langues) est dans public/cine : on l'améliore sans réinstaller l'app.
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {BackHandler, StyleSheet, Text, View} from 'react-native';
import {WebView} from '@amazon-devices/webview';

// Adresse de la Z200. Si elle change, change-la ici et relance vega/installer-cine.sh.
const PAGE = 'http://192.168.2.99:8080/cine/';   // NOSONAR : le panneau roule en http sur le réseau de la maison
const NUIT = '#150e18';

export const App = () => {
  const page = useRef<any>(null);
  const [essai, setEssai] = useState(0);        // change = la page est rechargée au complet
  const [panne, setPanne] = useState(false);

  // Retour : la page décide (sortir du film, revenir à l'accueil, quitter)
  useEffect(() => {
    const abonnement = BackHandler.addEventListener('hardwareBackPress', () => {
      if (panne || !page.current) return false;   // Vega ferme l'app
      page.current.injectJavaScript("window.cineTouche && window.cineTouche('retour'); true;");
      return true;
    });
    return () => abonnement.remove();
  }, [panne]);

  // La fenêtre signale aussi les petites erreurs, comme un bout de vidéo annulé quand on avance dans le film.
  // C'est une vraie panne seulement si la page ne donne plus signe de vie après (elle le fait toutes les 4 secondes).
  const signe = useRef(false);
  const doute = useRef<ReturnType<typeof setTimeout> | null>(null);
  const oublier = useCallback(() => {
    if (doute.current) clearTimeout(doute.current);
    doute.current = null;
  }, []);
  const erreur = useCallback(() => {
    if (doute.current) return;
    doute.current = setTimeout(() => { doute.current = null; signe.current = false; setPanne(true); }, signe.current ? 15000 : 3000);
  }, []);
  const message = useCallback((e: any) => {
    if (e.nativeEvent.data === 'fermer') { BackHandler.exitApp(); return; }
    signe.current = true;
    oublier();
  }, [oublier]);
  useEffect(() => oublier, [oublier]);

  // La tour redémarre ou le Wi-Fi a coupé : on réessaie toutes les 5 secondes
  useEffect(() => {
    if (!panne) return undefined;
    const t = setTimeout(() => { setPanne(false); setEssai(n => n + 1); }, 5000);
    return () => clearTimeout(t);
  }, [panne]);

  if (panne) {
    return (
      <View style={[s.plein, s.centre]}>
        <Text style={s.titre}>La tour ne répond pas</Text>
        <Text style={s.texte}>Je réessaie tout seul. Vérifie que la Z200 est allumée.</Text>
      </View>
    );
  }
  return (
    <View style={s.plein}>
      <WebView
        key={essai}
        ref={page}
        style={s.plein}
        source={{uri: PAGE}}
        hasTVPreferredFocus={true}
        javaScriptEnabled={true}
        domStorageEnabled={true}
        allowSystemKeyEvents={true}
        allowsDefaultMediaControl={true}
        mediaPlaybackRequiresUserAction={false}
        onError={erreur}
        onMessage={message}
      />
    </View>
  );
};

const s = StyleSheet.create({
  plein: {flex: 1, backgroundColor: NUIT},
  centre: {alignItems: 'center', justifyContent: 'center'},
  titre: {color: '#f4ebe6', fontSize: 56, fontWeight: '600'},
  texte: {color: '#b9aab2', fontSize: 28, marginTop: 20},
});
