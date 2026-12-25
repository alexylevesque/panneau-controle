# À faire plus tard

Idées notées pour le panneau, à faire quand Alexy le demande.

## Mac (pages qu'on fait glisser dans Appareils)
- [x] Stats : processeur, mémoire, disque, température, ventilateurs, allumé depuis
- ❌ Terminal : retiré (« enleve tout court le terminal »), le Mac refuse maintenant toute commande sauf la page Fichiers
- ❌ Fichiers : retiré (« enelve aussi al section fichier … jen ai pas besoin »)

## iPhone
- ❌ Santé (pas, créatine, entraînement, sommeil et réveil) : retiré (« enleve la section santer ausis finalement jen veut pue »)

## Mac mini
- [x] Le programme Mac marche sur plusieurs Mac : le Mac mini apparaît comme « macmini » (🖥️), avec stats et Faire sonner
- [x] Bouton « Éteindre » (arrêt forcé autorisé une fois avec /etc/sudoers.d/panneau sur le Mac mini). Rallumer : bouton du Mac, ou plus tard une prise intelligente + « Démarrer après une panne de courant »

## Nouvelles sections
- [x] Imprimante (Bambu Lab P1S) : progression, temps restant, températures, ventilos, filament AMS, caméra, pause/arrêt/lumière/vitesse, alerte de fin sur l'iPhone
- [x] Imprimante : surveillance IA (spaghetti). Gemini regarde la caméra aux 3 min dès la couche 3 ; s'il voit un raté, un 2e modèle confirme sur une nouvelle image 20 s plus tard, puis pause + alerte iPhone. Interrupteur et bouton « Vérifier » sur la page Imprimante (réglage dans imprimante-ia.json).
- [x] Imprimante : « Assez de filament ? » pendant l'impression (grammes qui restent à imprimer d'après le .3mf contre le reste de la bobine, bobine de secours pareille comptée), alerte iPhone une fois si ça manque
- [x] Imprimante : quand l'IA voit un raté, Gemini explique la cause probable et quoi changer (bannière de pause, historique, alerte iPhone ; bouton « Pourquoi ça a raté ? » sur les vieux ratés)
- [x] Imprimante : coût de chaque impression en $ (filament + électricité ~120 W) et total du mois dans l'historique ; prix réglables dans Réglages > Imprimante 3D (imprimante-prix.json)
- [x] Imprimante : inventaire des bobines : couleur, marque, grammes et % qui restent même sans puce Bambu (entré à l'œil ou pesé, puis baisse tout seul à chaque impression d'après le .3mf), bobines en stock, alerte iPhone pour racheter sous un seuil réglable (imprimante-bobines.json)
- [ ] Imprimante : lancer une impression depuis la tablette (fichiers du Mac ou MakerWorld)
- [x] Imprimante : % de bobine utilisé par impression (poids lu dans le .3mf sur la carte SD par FTPS ; sinon bobines Bambu RFID), stats du mois, historique des impressions et des vérifications de l'IA (imprimante-filament.json)
- [x] Maison : page avec des tuiles. Wi-Fi fait (Internet en direct, appareils branchés, QR pour partager ; test de vitesse retiré à sa demande)
- [x] Maison : Prises — barres Geeni via Smart Life (connexion par code QR, voir GUIDE-PRISES.md), allumer/éteindre chaque prise, noms, rappel avant de couper le Mac mini
- [x] Maison : Lumières (Kasa HS220) et Température (câble capteur du RM4 mini, graphique 24 h)
- [ ] Prises : consommation (W) et coût par mois de chaque prise, tarif Hydro-Québec D 2026 (11,142 ¢/kWh + taxes). Mesuré si la barre envoie cur_power, sinon estimé selon le nom; heures allumées comptées sur 30 jours. Code prêt : plus-tard/prises-consommation.patch dans les fichiers du projet.
- [x] Maison : télécommandes infrarouges et température/humidité avec le BroadLink RM4 mini (câble capteur HTS2), en local sur le Wi-Fi. Voir GUIDE-RM4.md.
- [x] Section IA : vrai chat avec Gemini (API gratuite) dans le panneau. Conversations créées automatiquement et gardées sur la tablette (ia-convos.json), clé dans ia.json. Le modèle « flash » le plus récent est choisi tout seul. (Avant : boutons qui ouvraient les sites dans Firefox, abandonné car les réponses sortaient du panneau.)

## Objets à imprimer
- [ ] Support mural (STL) pour la tablette (Galaxy Tab A 10.1, SM-T580 : 254,2 × 155,3 × 8,2 mm, port USB-C en bas) avec passage pour le chargeur, à imprimer sur la P1S
- [x] Appareils iPhone : page Musique (pochette Deezer gardée sur la tablette, fond flouté, volume en slider), ✕ sur les notifs, appareils coupés > 5 min cachés
- [x] iPhone : répondre aux messages (Gemini propose 3 réponses, le Mac envoie par Messages), écran d'appel plein écran avec la photo du contact (tirée des Contacts du Mac), paroles synchronisées dans la page Musique (LRCLIB)

## Nouveautés (déc. 2026)
- [x] Thème jour (ciel bleu) du lever au coucher du soleil, bleu nuit le soir. Calcul du soleil fait sur la tablette.
- [x] Écran de veille après 5 min : photos d'un album partagé iCloud (Réglages > Choisir l'album photos), heure, météo. Toucher pour réveiller.
- [x] Accueil en widgets : appui long ou Réglages > Modifier les widgets. 3 tailles, glisser pour déplacer.
- [x] Nouveau design (23 déc. 2026) : menu à gauche, accueil en grosses tuiles fixes (remplace les widgets), pages et écran de veille assortis, plus de glissement entre les pages.
- [x] Style « Hearth » (24 déc. 2026) : fond prune, accent cuivre, titres à empattements. Les couleurs et les polices se changent au début d'index.html ; l'accueil est dans accueil.css / accueil.js, les autres pages dans pages.css.
- [x] « Hey Pablo » : la tablette envoie le son, la Z200 reconnaît le mot (openWakeWord), Gemini choisit l'action avec l'état du panneau. Remplace « Hé iPad ».
- [x] Google Home : la voix du panneau, les réponses de Pablo et le son des vidéos sortent du haut-parleur choisi dans Réglages > Tablette.
- [x] Pablo : plusieurs ordres dans une phrase, et mémoire (« souviens-toi que… »).
- [x] Imprimante qui parle : Pablo annonce dans le Google Home quand l'impression est finie, et quand il y a un problème (avec la cause), même si aucune page n'est ouverte. Pas la nuit.
- [x] Maison > Porte : une caméra USB sur la Z200 allume la lumière quand ça bouge, à certaines heures, et dit si la porte est ouverte ou fermée. Voir GUIDE-PORTE.md.
- [ ] « Hey Pablo » depuis les autres appareils (iPhone, ordi) : le serveur accepte déjà plusieurs micros, mais un navigateur exige HTTPS pour ouvrir le sien.
- [ ] Plus tard : bouton dans Réglages pour changer le thème à la main.

## Mis de côté (visible dans Réglages > À faire plus tard)
- [ ] Contrôler le panneau depuis l'iPhone, même hors de la maison (Tailscale, gratuit, panneau dans Safari). Mis de côté le 8 déc. 2026 : « pour l'instant je ne vois pas le but ».
- [ ] Bouton pour forcer le thème jour ou soir dans Réglages. Mis de côté le 3 déc. 2026.
- [ ] Entrée de boss : en arrivant à la maison, sa chanson part et les LED s'allument. Mis de côté le 23 déc. 2026.
- [ ] Tes propres phrases pour Pablo : une phrase dite à Pablo lance tout ce qu'Alexy a décidé (phrases à définir plus tard). Mis de côté le 23 déc. 2026.
- [ ] Mode film : la lumière s'éteint, les LED se tamisent et la télé s'allume. Mis de côté le 23 déc. 2026.
