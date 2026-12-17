package ca.panneau.pont;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ParcelUuid;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.Charset;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedList;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * Pont Bluetooth entre les iPhone et le panneau (autant d'iPhone que tu veux).
 * La tablette agit comme une montre : elle lit les notifications de l'iPhone (ANCS d'Apple)
 * et les envoie au panneau (adresse choisie dans l'appli, voir Adresse.java). Elle peut aussi accepter / refuser un appel.
 */
public class PontService extends Service {
    // Service ANCS d'Apple
    static final UUID ANCS = UUID.fromString("7905F431-B5CE-4E99-A40F-4B1E122D00D0");
    static final UUID NOTIF_SOURCE = UUID.fromString("9FBF120D-6301-42D9-8C58-25E699A21DBD");
    static final UUID CONTROL_POINT = UUID.fromString("69D1D8F3-45E1-49A8-9821-9BBDFDAAD9D9");
    static final UUID DATA_SOURCE = UUID.fromString("22EAC6E9-24D6-4BB5-BE44-B36ACE7C7BFB");
    static final UUID BATTERIE = UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb");
    static final UUID NIVEAU = UUID.fromString("00002a19-0000-1000-8000-00805f9b34fb");
    // Service média d'Apple (AMS) : la musique qui joue sur l'iPhone
    static final UUID AMS = UUID.fromString("89D3502B-0F36-433A-8EF4-C502AD55F8DC");
    static final UUID AMS_COMMANDE = UUID.fromString("9B3C81D8-57B1-4A8A-B8DF-0E56F7CA51C2");
    static final UUID AMS_MAJ = UUID.fromString("2F7CABCE-808D-411F-9A0C-BB92BA96C102");
    static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    // Notre propre service (pour que l'iPhone nous trouve sous le nom « Panneau »)
    static final UUID MON_SERVICE = UUID.fromString("5a1e0001-7a3b-4c2d-9e10-70616e6e6561");
    static final UUID MA_CARAC = UUID.fromString("5a1e0002-7a3b-4c2d-9e10-70616e6e6561");


    static volatile String etat = "Démarrage…";
    static volatile PontService instance;
    static volatile String apercu = "[]";                          // les iPhone, pour l'écran de l'appli
    static final Map<String, String> NOMS = new java.util.concurrent.ConcurrentHashMap<>();   // id du panneau → nom
    private static final LinkedList<String> JOURNAL = new LinkedList<>();

    private final Handler h = new Handler(Looper.getMainLooper());
    private BluetoothManager bm;
    private BluetoothAdapter ba;
    private BluetoothGattServer serveur;
    private BluetoothLeAdvertiser annonceur;
    private SharedPreferences prefs;
    private volatile boolean actif = false;
    private Ecoute ecoute;

    // Un « lien » par iPhone connu, par adresse Bluetooth
    private final Map<String, Lien> liens = new HashMap<>();

    // ---------- Démarrage ----------
    static void demarrer(Context c) {
        Intent i = new Intent(c, PontService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }

    static void oublier(Context c) {
        c.getSharedPreferences("pont", MODE_PRIVATE).edit().clear().apply();
        // Arrête aussi les liens en cours : sinon le pont essaie encore de joindre l'ancien iPhone aux 5 s
        final PontService p = instance;
        if (p != null) p.h.post(() -> { for (Lien l : p.liens.values()) l.fermer(); p.liens.clear(); p.majEtat(); });
        log("iPhone oubliés. Retire aussi « Panneau » dans Réglages > Bluetooth de chaque iPhone.");
    }

    static synchronized void log(String s) {
        String t = new SimpleDateFormat("HH:mm:ss", Locale.CANADA_FRENCH).format(new Date());
        JOURNAL.addFirst(t + "  " + s);
        while (JOURNAL.size() > 80) JOURNAL.removeLast();
    }

    static synchronized String journal() {
        StringBuilder b = new StringBuilder();
        for (String s : JOURNAL) b.append(s).append('\n');
        return b.toString();
    }

    // Pour l'écran de l'appli (pont.html) : état, iPhone et journal
    static String donnees(String version) {
        try {
            JSONObject o = new JSONObject();
            o.put("etat", etat);
            BluetoothAdapter ba = BluetoothAdapter.getDefaultAdapter();
            o.put("bt", ba != null && ba.isEnabled());
            o.put("version", version);
            o.put("iphones", new JSONArray(apercu));
            o.put("journal", journal());
            o.put("voix", Ecoute.etat);
            return o.toString();
        } catch (Exception e) { return "{}"; }
    }

    private void majApercu() {
        JSONArray a = new JSONArray();
        for (Lien l : liens.values()) {
            if (l.qui == null && !l.relie) continue;
            try {
                String nom = l.qui == null ? null : NOMS.get(l.qui);
                a.put(new JSONObject().put("nom", nom != null ? nom : l.nom()).put("pret", l.pret())
                    .put("musique", l.amsEtape >= 4).put("pile", l.dernierePile));
            } catch (Exception e) { }
        }
        apercu = a.toString();
    }

    private void majEtat() {
        int n = 0;
        StringBuilder noms = new StringBuilder();
        for (Lien l : liens.values()) if (l.pret()) { n++; noms.append(noms.length() > 0 ? ", " : "").append(l.qui); }
        etat = n == 0 ? (liens.isEmpty() ? "Prêt : connecte un iPhone à « Panneau »" : "En attente des iPhone…")
                      : (n == 1 ? "iPhone connecté ✔ (" + noms + ")" : n + " iPhone connectés ✔ (" + noms + ")");
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        premierPlan();
        instance = this;
        if (!actif) { actif = true; initialiser(); }
        return START_STICKY;
    }

    private void premierPlan() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        Notification.Builder nb;
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel("pont", "Pont iPhone", NotificationManager.IMPORTANCE_LOW));
            nb = new Notification.Builder(this, "pont");
        } else nb = new Notification.Builder(this);
        PendingIntent pi = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        nb.setContentTitle("Pont iPhone actif").setContentText("Relie tes iPhone au panneau")
          .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth).setContentIntent(pi).setOngoing(true);
        startForeground(1, nb.build());
    }

    private void initialiser() {
        prefs = getSharedPreferences("pont", MODE_PRIVATE);
        Adresse.base(this);   // charge l'adresse du panneau choisie dans l'appli
        ecoute = new Ecoute(this);   // commande vocale « Hé iPad » (marche même sans Bluetooth)
        ecoute.demarrer();
        bm = (BluetoothManager) getSystemService(BLUETOOTH_SERVICE);
        ba = bm == null ? null : bm.getAdapter();
        if (ba == null) { etat = "Pas de Bluetooth sur cet appareil"; log(etat); return; }
        IntentFilter f = new IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED);
        f.addAction(BluetoothAdapter.ACTION_STATE_CHANGED);
        registerReceiver(recepteur, f);
        new Thread(this::boucleCommandes, "commandes").start();
        h.postDelayed(surveiller, 60000);
        if (!ba.isEnabled()) { etat = "Le Bluetooth est éteint : allume-le"; log(etat); return; }
        demarrerBluetooth();
    }

    // ---------- Chien de garde : répare tout seul quand l'iPhone ne revient pas ----------
    // Le Bluetooth d'Android 6 reste parfois coincé : l'iPhone se connecte mais les notifications ne viennent jamais.
    // Éteindre et rallumer le Bluetooth règle ça ; on le fait donc nous-mêmes au lieu de demander à l'utilisateur.
    private int minutesSansIphone = 0, minutesEteint = 0;
    private long dernierRedemarrage = 0;
    private boolean redemarrageEnCours = false;
    private final Runnable surveiller = new Runnable() {
        @Override public void run() {
            if (!actif) return;
            h.postDelayed(this, 60000);
            if (ba == null) return;
            if (!ba.isEnabled()) {
                // Bluetooth éteint depuis 2 min (pas par nous) : on le rallume
                if (++minutesEteint >= 2 && !redemarrageEnCours) { log("Bluetooth éteint depuis 2 min, je le rallume"); minutesEteint = 0; try { ba.enable(); } catch (Exception e) { } }
                return;
            }
            minutesEteint = 0;
            boolean connu = !liens.isEmpty() || !prefs.getStringSet("connus", Collections.<String>emptySet()).isEmpty() || prefs.getString("iphone", null) != null;
            boolean unPret = false;
            for (Lien l : liens.values()) if (l.pret()) unPret = true;
            minutesSansIphone = (connu && !unPret) ? minutesSansIphone + 1 : 0;
            if (minutesSansIphone >= 2 && System.currentTimeMillis() - dernierRedemarrage > 5 * 60000) {
                log("Aucun iPhone relié depuis 2 min : je redémarre le Bluetooth");
                minutesSansIphone = 0;
                dernierRedemarrage = System.currentTimeMillis();
                redemarrageEnCours = true;
                try { ba.disable(); } catch (Exception e) { redemarrageEnCours = false; }
                // Si l'extinction ne vient jamais, on n'attend pas pour rien
                h.postDelayed(() -> { if (redemarrageEnCours && !ba.isEnabled()) { redemarrageEnCours = false; try { ba.enable(); } catch (Exception e) { } } }, 15000);
            }
        }
    };

    // Après un redémarrage du Bluetooth, Android 6 n'est pas toujours prêt tout de suite :
    // le serveur ou l'annonce peuvent échouer. On réessaie au lieu de rester muet pour toujours.
    private int essaisBluetooth = 0;
    private void reessayerBluetooth(String pourquoi) {
        if (!actif || ba == null || !ba.isEnabled()) return;
        if (++essaisBluetooth > 6) {
            essaisBluetooth = 0;
            if (System.currentTimeMillis() - dernierRedemarrage > 60000) {
                log(pourquoi + " : je redémarre le Bluetooth");
                dernierRedemarrage = System.currentTimeMillis();
                redemarrageEnCours = true;
                try { ba.disable(); } catch (Exception e) { redemarrageEnCours = false; }
            }
            return;
        }
        log(pourquoi + " : je réessaie dans 5 s (" + essaisBluetooth + "/6)");
        h.removeCallbacks(reessai);
        h.postDelayed(reessai, 5000);
    }
    private final Runnable reessai = () -> { if (actif && ba != null && ba.isEnabled()) { ouvrirServeur(); annoncer(); } };

    private void demarrerBluetooth() {
        ouvrirServeur();
        annoncer();
        // Les iPhone déjà connus : l'ancien réglage « iphone » (version 1) + la liste « connus »
        String ancien = prefs.getString("iphone", null);
        if (ancien != null) lien(ancien, true);
        for (String adr : prefs.getStringSet("connus", Collections.<String>emptySet())) lien(adr, false);
        majEtat();
    }

    private Lien lien(String adresse, boolean ancien) {
        adresse = adresse.toUpperCase(Locale.ROOT);
        Lien l = liens.get(adresse);
        if (l == null) {
            l = new Lien(adresse, ancien || adresse.equals(prefs.getString("iphone", "")));
            liens.put(adresse, l);
            l.connecter(true);
        }
        return l;
    }

    private void retenir(String adresse) {
        java.util.Set<String> s = new java.util.HashSet<>(prefs.getStringSet("connus", Collections.<String>emptySet()));
        if (s.add(adresse)) prefs.edit().putStringSet("connus", s).apply();
    }

    // ---------- Côté « périphérique » : les iPhone se connectent à nous ----------
    private void ouvrirServeur() {
        if (serveur != null) return;
        serveur = bm.openGattServer(this, new BluetoothGattServerCallback() {
            @Override public void onConnectionStateChange(BluetoothDevice d, int status, int newState) {
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    log("Un appareil s'est connecté : " + d.getAddress());
                    h.post(() -> {
                        Lien l = lien(d.getAddress(), false);
                        // L'iPhone est là : si notre lien vers lui n'est pas encore établi, on abandonne
                        // l'attente automatique (lente) et on se connecte directement tout de suite
                        // (une seule fois aux 10 s : l'iPhone se connecte souvent 3-4 fois d'affilée)
                        if (!l.relie && System.currentTimeMillis() - l.derniereTentative > 10000) { log(l.nom() + " : je me connecte à lui directement"); l.fermer(); l.connecter(false); }
                    });
                    // On continue de s'annoncer pour qu'un autre iPhone puisse aussi se connecter
                    h.postDelayed(PontService.this::annoncer, 1500);
                }
            }
            @Override public void onCharacteristicReadRequest(BluetoothDevice d, int id, int off, BluetoothGattCharacteristic c) {
                serveur.sendResponse(d, id, BluetoothGatt.GATT_SUCCESS, 0, "Panneau".getBytes(Charset.forName("UTF-8")));
            }
        });
        if (serveur == null) { log("Impossible d'ouvrir le serveur Bluetooth"); reessayerBluetooth("Serveur pas prêt"); return; }
        BluetoothGattService s = new BluetoothGattService(MON_SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY);
        s.addCharacteristic(new BluetoothGattCharacteristic(MA_CARAC, BluetoothGattCharacteristic.PROPERTY_READ, BluetoothGattCharacteristic.PERMISSION_READ));
        serveur.addService(s);
    }

    private final AdvertiseCallback rappelAnnonce = new AdvertiseCallback() {
        @Override public void onStartSuccess(AdvertiseSettings s) { essaisBluetooth = 0; log("Annonce Bluetooth active"); }
        @Override public void onStartFailure(int code) {
            if (code == ADVERTISE_FAILED_ALREADY_STARTED) return;
            log("Annonce Bluetooth refusée (code " + code + ")");
            reessayerBluetooth("Annonce refusée");
        }
    };

    private void annoncer() {
        if (!ba.isMultipleAdvertisementSupported()) {
            log("Cette tablette ne peut pas s'annoncer en Bluetooth LE (mode périphérique non supporté).");
            return;
        }
        annonceur = ba.getBluetoothLeAdvertiser();
        if (annonceur == null) { log("Annonceur indisponible"); return; }
        try { ba.setName("Panneau"); } catch (Exception e) { /* pas grave */ }
        try { annonceur.stopAdvertising(rappelAnnonce); } catch (Exception e) { }
        AdvertiseSettings reglages = new AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
            .setConnectable(true).setTimeout(0)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM).build();
        AdvertiseData donnees = new AdvertiseData.Builder().addServiceUuid(new ParcelUuid(MON_SERVICE)).build();
        AdvertiseData reponse = new AdvertiseData.Builder().setIncludeDeviceName(true).build();
        annonceur.startAdvertising(reglages, donnees, reponse, rappelAnnonce);
    }

    // ---------- Côté « client » : un lien par iPhone, qui lit ses notifications ----------
    private class Lien {
        final String adresse;
        final boolean ancien;            // ton premier iPhone (version 1 de l'appli) = « iphone » dans le panneau
        String qui = null;               // id dans le panneau (iphone, iphone16, …)
        BluetoothGatt gatt;
        final ArrayDeque<Integer> aDemander = new ArrayDeque<>();
        final Map<Integer, Integer> categories = new HashMap<>();
        final Map<Integer, Integer> essais = new HashMap<>();
        Integer enCours = null;
        final ByteArrayOutputStream tampon = new ByteArrayOutputStream();
        final ArrayDeque<byte[]> ecritures = new ArrayDeque<>();
        boolean ecritureEnCours = false;
        int etape = 0;                   // 0 = rien, 1 = Data Source activé, 2 = tout activé
        int dernierePile = -1;
        boolean relie = false;           // connexion client établie
        int amsEtape = 0;                // musique : 0 = rien, 1 = MTU fait, 2 = abonné, 3 = lecteur demandé, 4 = prêt
        final ArrayDeque<Integer> amsCmds = new ArrayDeque<>();
        boolean amsEcrit = false;

        Lien(String adresse, boolean ancien) { this.adresse = adresse; this.ancien = ancien; }

        boolean pret() { return etape >= 2 && qui != null; }
        String nom() { return qui != null ? qui : adresse.substring(adresse.length() - 5); }

        long derniereTentative = 0;
        void connecter(boolean auto) {
            if (gatt != null) return;
            if (!auto) derniereTentative = System.currentTimeMillis();   // seulement les connexions directes
            try {
                BluetoothDevice d = ba.getRemoteDevice(adresse);
                if (Build.VERSION.SDK_INT >= 23) gatt = d.connectGatt(PontService.this, auto, rappels, BluetoothDevice.TRANSPORT_LE);
                else gatt = d.connectGatt(PontService.this, auto, rappels);
            } catch (Exception e) { log("Adresse invalide : " + e.getMessage()); }
        }

        void fermer() {
            // disconnect() avant close() : sinon Android 6 garde une connexion fantôme, et après quelques-unes
            // le Bluetooth refuse toute nouvelle connexion (il fallait l'éteindre et le rallumer à la main)
            if (gatt != null) { try { gatt.disconnect(); } catch (Exception e) { } try { gatt.close(); } catch (Exception e) { } gatt = null; }
            relie = false; etape = 0; amsEtape = 0; amsCmds.clear(); amsEcrit = false; enCours = null; aDemander.clear(); ecritures.clear(); ecritureEnCours = false; tampon.reset();
        }

        // Envoie au panneau en disant de quel iPhone il s'agit
        void envoyer(JSONObject o) {
            if (qui == null) return;
            try { o.put("qui", qui); } catch (Exception e) { }
            PontService.this.envoyer("ancs", o.toString());
        }

        // Demande au panneau quel appareil c'est (une fois)
        void identifier(Runnable ensuite) {
            if (qui != null) { ensuite.run(); return; }
            new Thread(() -> {
                String r = poster("lier", "{\"adresse\":\"" + adresse + "\",\"ancien\":" + ancien + "}");
                String id = null;
                try { id = new JSONObject(r).optString("result", null); } catch (Exception e) { }
                final String fid = id;
                h.post(() -> {
                    if (fid == null || fid.isEmpty()) { log("Panneau injoignable, je réessaie…"); h.postDelayed(() -> identifier(ensuite), 5000); return; }
                    qui = fid; log("iPhone " + adresse + " = « " + qui + " » dans le panneau");
                    ensuite.run();
                });
            }).start();
        }

        final BluetoothGattCallback rappels = new BluetoothGattCallback() {
            @Override public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
                h.post(() -> {
                    if (newState == BluetoothProfile.STATE_CONNECTED) {
                        relie = true;
                        log(nom() + " : connecté, recherche des notifications…");
                        // Petite pause : sur Android 6, chercher tout de suite après une reconnexion bloque parfois
                        h.postDelayed(() -> { if (gatt == g) g.discoverServices(); }, 800);
                        // Chien de garde : si ce n'est pas prêt dans 25 s, on recommence au complet
                        h.postDelayed(() -> {
                            if (gatt == g && !pret()) {
                                log(nom() + " : bloqué, je reconnecte…");
                                fermer(); majEtat();
                                connecter(false);
                            }
                        }, 25000);
                    } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                        log(nom() + " : déconnecté (Bluetooth coupé ou trop loin), je me reconnecte…");
                        try { envoyer(new JSONObject().put("connecte", false)); } catch (Exception e) { }
                        fermer(); majEtat();
                        h.postDelayed(() -> connecter(true), 5000);
                    }
                });
            }

            @Override public void onServicesDiscovered(BluetoothGatt g, int status) {
                h.post(() -> {
                    BluetoothGattService s = g.getService(ANCS);
                    if (s == null) {
                        log("Pas de notifications sur cet appareil (pas un iPhone, ou pas encore jumelé)");
                        if (g.getDevice().getBondState() != BluetoothDevice.BOND_BONDED) { g.getDevice().createBond(); return; }
                        fermer(); liens.remove(adresse);
                        return;
                    }
                    retenir(adresse);
                    identifier(() -> { etape = 0; activer(s.getCharacteristic(DATA_SOURCE)); });
                });
            }

            @Override public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
                h.post(() -> {
                    if (status == 5 || status == 15 || status == 137) {   // pas encore jumelé / chiffré
                        log(nom() + " : jumelage demandé, accepte sur l'iPhone");
                        if (g.getDevice().getBondState() == BluetoothDevice.BOND_NONE) g.getDevice().createBond();
                        return;
                    }
                    if (NIVEAU.equals(d.getCharacteristic().getUuid())) { g.readCharacteristic(d.getCharacteristic()); return; }
                    if (AMS_MAJ.equals(d.getCharacteristic().getUuid())) {
                        if (status != BluetoothGatt.GATT_SUCCESS) { log(nom() + " : musique indisponible (" + status + ")"); return; }
                        amsEtape = 2; amsContinuer(); return;
                    }
                    if (status != BluetoothGatt.GATT_SUCCESS) { log(nom() + " : erreur d'activation (" + status + ")"); return; }
                    BluetoothGattService s = g.getService(ANCS);
                    if (s == null) return;
                    if (DATA_SOURCE.equals(d.getCharacteristic().getUuid())) {
                        etape = 1;
                        activer(s.getCharacteristic(NOTIF_SOURCE));
                    } else {
                        etape = 2;
                        log(qui + " : connecté ✔");
                        majEtat();
                        try { envoyer(new JSONObject().put("connecte", true)); } catch (Exception e) { }
                        BluetoothGattService b = g.getService(BATTERIE);
                        if (b != null && b.getCharacteristic(NIVEAU) != null) activer(b.getCharacteristic(NIVEAU));
                        ecrireSuivant();
                        // La musique, un peu plus tard (une seule opération Bluetooth à la fois sur Android)
                        final BluetoothGatt gg = g;
                        h.postDelayed(() -> { if (gatt == gg && amsEtape == 0) amsDemarrer(); }, 2500);
                    }
                });
            }

            @Override public void onMtuChanged(BluetoothGatt g, int mtu, int status) {
                h.post(() -> { if (gatt == g && amsEtape == 0) { amsEtape = 1; amsContinuer(); } });
            }

            @Override public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
                final byte[] v = c.getValue().clone();
                final UUID u = c.getUuid();
                h.post(() -> {
                    if (NIVEAU.equals(u)) recuPile(v);
                    else if (NOTIF_SOURCE.equals(u)) recuNotif(v);
                    else if (DATA_SOURCE.equals(u)) recuDonnees(v);
                    else if (AMS_MAJ.equals(u)) recuMusique(v);
                });
            }

            @Override public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
                final byte[] v = c.getValue() == null ? new byte[0] : c.getValue().clone();
                if (status == BluetoothGatt.GATT_SUCCESS && NIVEAU.equals(c.getUuid())) h.post(() -> recuPile(v));
            }

            @Override public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
                final UUID u = c.getUuid();
                h.post(() -> {
                    if (AMS_MAJ.equals(u)) {
                        if (amsEtape == 2 || amsEtape == 3) { amsEtape++; amsContinuer(); }
                        else if (amsEcrit) { amsEcrit = false; amsEnvoyer(); }   // fin d'un rafraîchissement
                    }
                    else if (AMS_COMMANDE.equals(u)) { amsEcrit = false; amsEnvoyer(); }
                    else { ecritureEnCours = false; ecrireSuivant(); }
                });
            }
        };

        void activer(BluetoothGattCharacteristic c) {
            if (gatt == null || c == null) return;
            gatt.setCharacteristicNotification(c, true);
            BluetoothGattDescriptor d = c.getDescriptor(CCCD);
            if (d == null) { log("Descripteur manquant"); return; }
            d.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
            gatt.writeDescriptor(d);
        }

        void recuPile(byte[] v) {
            if (v.length < 1) return;
            int p = v[0] & 0xff;
            if (p > 100 || p == dernierePile) return;
            dernierePile = p;
            log(qui + " : pile " + p + " %");
            try { envoyer(new JSONObject().put("batterie", p)); } catch (Exception e) { }
        }

        // Notification Source : [événement, drapeaux, catégorie, compte, uid (4 octets)]
        void recuNotif(byte[] v) {
            if (v.length < 8) return;
            int evt = v[0] & 0xff, cat = v[2] & 0xff;
            int uid = (v[4] & 0xff) | ((v[5] & 0xff) << 8) | ((v[6] & 0xff) << 16) | ((v[7] & 0xff) << 24);
            if (evt == 2) {   // retirée
                categories.remove(uid);
                try { envoyer(new JSONObject().put("evt", "retrait").put("uid", uid & 0xffffffffL)); } catch (Exception e) { }
                return;
            }
            categories.put(uid, cat);
            if (!aDemander.contains(uid)) aDemander.add(uid);
            demanderSuivant();
        }

        // Demande titre, sous-titre, texte et appli d'une notification
        void demanderSuivant() {
            if (enCours != null || aDemander.isEmpty()) return;
            enCours = aDemander.poll();
            tampon.reset();
            int u = enCours;
            byte[] cmd = { 0, (byte) u, (byte) (u >> 8), (byte) (u >> 16), (byte) (u >> 24),
                0, 1, (byte) 64, 0, 2, (byte) 64, 0, 3, (byte) 255, 0 };
            ecrire(cmd);
            final Integer attendu = enCours;
            h.postDelayed(() -> {
                if (!attendu.equals(enCours)) return;
                enCours = null;
                int n = essais.containsKey(attendu) ? essais.get(attendu) : 0;
                if (n < 2 && categories.containsKey(attendu)) { essais.put(attendu, n + 1); aDemander.addFirst(attendu); log(nom() + " : notif sans réponse, je redemande"); }
                else { essais.remove(attendu); log(nom() + " : notif perdue (pas de réponse de l'iPhone)"); }
                demanderSuivant();
            }, 4000);
        }

        // Data Source : [0, uid(4), puis pour chaque attribut : id(1) longueur(2) valeur]
        void recuDonnees(byte[] v) {
            if (enCours == null) return;
            tampon.write(v, 0, v.length);
            byte[] b = tampon.toByteArray();
            if (b.length < 5) return;
            // Réponse d'une ancienne demande (arrivée trop tard) : on l'ignore
            int uidRecu = (b[1] & 0xff) | ((b[2] & 0xff) << 8) | ((b[3] & 0xff) << 16) | ((b[4] & 0xff) << 24);
            if (uidRecu != enCours) { tampon.reset(); return; }
            String[] vals = new String[4];
            int p = 5;
            for (int n = 0; n < 4; n++) {
                if (p + 3 > b.length) return;
                int id = b[p] & 0xff, len = (b[p + 1] & 0xff) | ((b[p + 2] & 0xff) << 8);
                if (p + 3 + len > b.length) return;
                if (id < 4) vals[id] = new String(b, p + 3, len, Charset.forName("UTF-8"));
                p += 3 + len;
            }
            int uid = enCours;
            Integer cat = categories.get(uid);
            enCours = null;
            try {
                JSONObject o = new JSONObject();
                o.put("evt", "ajout");
                o.put("uid", uid & 0xffffffffL);
                o.put("appId", vals[0] == null ? "" : vals[0]);
                o.put("titre", vals[1] == null ? "" : vals[1]);
                o.put("sousTitre", vals[2] == null ? "" : vals[2]);
                o.put("texte", vals[3] == null ? "" : vals[3]);
                o.put("categorie", cat != null && cat == 1 ? "appel" : String.valueOf(cat));
                o.put("heure", new SimpleDateFormat("HH:mm", Locale.CANADA_FRENCH).format(new Date()));
                envoyer(o);
                essais.remove(uid);
                if (cat != null && cat == 1) log(qui + " : appel entrant de " + vals[1]);
                else log(qui + " : notif " + (vals[0] == null ? "?" : vals[0].replaceAll("^com\\.apple\\.", "")) + " envoyée au panneau");
            } catch (Exception e) { log("Erreur : " + e.getMessage()); }
            demanderSuivant();
        }

        // Accepter (0) ou refuser (1) une notification (ex. un appel)
        void action(long uid, boolean positive) {
            int u = (int) uid;
            ecrire(new byte[] { 2, (byte) u, (byte) (u >> 8), (byte) (u >> 16), (byte) (u >> 24), (byte) (positive ? 0 : 1) });
            log(qui + " : " + (positive ? "appel accepté" : "appel refusé"));
        }

        // ---------- Musique (Apple Media Service) ----------
        BluetoothGattService ams() { return gatt == null ? null : gatt.getService(AMS); }

        void amsDemarrer() {
            if (ams() == null) { log(nom() + " : pas de musique sur cet iPhone"); return; }
            // Des messages plus grands, pour que les titres ne soient pas coupés
            boolean ok = false;
            try { ok = gatt.requestMtu(185); } catch (Exception e) { }
            final BluetoothGatt g = gatt;
            if (!ok) { amsEtape = 1; amsContinuer(); return; }
            h.postDelayed(() -> { if (gatt == g && amsEtape == 0) { amsEtape = 1; amsContinuer(); } }, 3000);
        }

        void amsContinuer() {
            BluetoothGattService s = ams();
            if (s == null) return;
            BluetoothGattCharacteristic maj = s.getCharacteristic(AMS_MAJ);
            if (maj == null) return;
            boolean ok = true;
            if (amsEtape == 1) {
                gatt.setCharacteristicNotification(maj, true);
                BluetoothGattDescriptor d = maj.getDescriptor(CCCD);
                if (d == null) return;
                d.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                ok = gatt.writeDescriptor(d);
            } else if (amsEtape == 2) {        // lecteur : nom, état/position, volume
                maj.setValue(new byte[] { 0, 0, 1, 2 });
                maj.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                ok = gatt.writeCharacteristic(maj);
            } else if (amsEtape == 3) {        // chanson : artiste, album, titre, durée
                maj.setValue(new byte[] { 2, 0, 1, 2, 3 });
                maj.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                ok = gatt.writeCharacteristic(maj);
            } else if (amsEtape == 4) {
                log(qui + " : musique reliée ✔");
                amsEnvoyer();
                return;
            }
            if (!ok) { final int e = amsEtape; h.postDelayed(() -> { if (amsEtape == e) amsContinuer(); }, 400); }
        }

        // Une commande : 0 lecture, 1 pause, 2 lecture/pause, 3 suivant, 4 précédent, 5/6 volume, 9/10 avancer/reculer
        void amsCommande(int n) { amsCmds.add(n); amsEnvoyer(); }

        // Toutes les 10 s, on redemande la chanson (ou l'état du lecteur) à l'iPhone. Il renvoie tout de suite
        // les valeurs actuelles : si un changement de chanson s'est perdu (Bluetooth occupé), le panneau se corrige.
        boolean amsTour = false;
        void amsRafraichir() {
            if (amsEtape < 4 || amsEcrit || ecritureEnCours || gatt == null) return;
            BluetoothGattService s = ams();
            BluetoothGattCharacteristic maj = s == null ? null : s.getCharacteristic(AMS_MAJ);
            if (maj == null) return;
            amsTour = !amsTour;
            maj.setValue(amsTour ? new byte[] { 2, 0, 1, 2, 3 } : new byte[] { 0, 0, 1, 2 });
            maj.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            amsEcrit = gatt.writeCharacteristic(maj);
        }

        void amsEnvoyer() {
            if (amsEcrit || amsCmds.isEmpty() || amsEtape < 4) return;
            if (ecritureEnCours) { h.postDelayed(this::amsEnvoyer, 200); return; }
            BluetoothGattService s = ams();
            if (s == null) return;
            BluetoothGattCharacteristic c = s.getCharacteristic(AMS_COMMANDE);
            if (c == null) { amsCmds.clear(); return; }
            c.setValue(new byte[] { (byte) (int) amsCmds.peek() });
            c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            amsEcrit = gatt.writeCharacteristic(c);
            if (amsEcrit) amsCmds.poll();
            else h.postDelayed(this::amsEnvoyer, 300);
        }

        // [entité, attribut, drapeaux, valeur en texte]
        void recuMusique(byte[] v) {
            if (v.length < 3 || qui == null) return;
            int ent = v[0] & 0xff, att = v[1] & 0xff;
            String val = new String(v, 3, v.length - 3, Charset.forName("UTF-8"));
            try {
                JSONObject o = new JSONObject();
                if (ent == 0 && att == 0) o.put("joueur", val);
                else if (ent == 0 && att == 1) {
                    String[] p = val.split(",");
                    o.put("etat", p.length > 0 && !p[0].isEmpty() ? Integer.parseInt(p[0].trim()) : 0);
                    if (p.length > 1 && !p[1].isEmpty()) o.put("vitesse", Double.parseDouble(p[1].trim()));
                    if (p.length > 2 && !p[2].isEmpty()) o.put("ecoule", Double.parseDouble(p[2].trim()));
                } else if (ent == 0 && att == 2) { if (!val.isEmpty()) o.put("volume", Double.parseDouble(val.trim())); }
                else if (ent == 2 && att == 0) o.put("artiste", val);
                else if (ent == 2 && att == 1) o.put("album", val);
                else if (ent == 2 && att == 2) o.put("titre", val);
                else if (ent == 2 && att == 3) { o.put("duree", val.isEmpty() ? 0 : Double.parseDouble(val.trim())); }
                else return;
                o.put("qui", qui);
                PontService.this.envoyer("musique", o.toString());
            } catch (Exception e) { /* valeur illisible : on l'ignore */ }
        }

        void ecrire(byte[] data) { ecritures.add(data); ecrireSuivant(); }

        void ecrireSuivant() {
            if (ecritureEnCours || ecritures.isEmpty() || gatt == null || etape < 2) return;
            if (amsEcrit) { h.postDelayed(this::ecrireSuivant, 200); return; }
            BluetoothGattService s = gatt.getService(ANCS);
            if (s == null) return;
            BluetoothGattCharacteristic cp = s.getCharacteristic(CONTROL_POINT);
            // peek puis poll seulement si l'écriture part : avant, une demande refusée (Bluetooth occupé,
            // par ex. par la musique) était perdue, et la notification n'arrivait jamais au panneau
            cp.setValue(ecritures.peek());
            cp.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            ecritureEnCours = gatt.writeCharacteristic(cp);
            if (ecritureEnCours) ecritures.poll();
            else h.postDelayed(this::ecrireSuivant, 300);
        }
    }

    private final BroadcastReceiver recepteur = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) {
            if (BluetoothAdapter.ACTION_STATE_CHANGED.equals(i.getAction())) {
                int st = i.getIntExtra(BluetoothAdapter.EXTRA_STATE, -1);
                if (st == BluetoothAdapter.STATE_ON) h.postDelayed(PontService.this::demarrerBluetooth, 1000);
                if (st == BluetoothAdapter.STATE_OFF) {
                    for (Lien l : liens.values()) l.fermer();
                    liens.clear(); serveur = null;
                    etat = "Le Bluetooth est éteint : allume-le"; log(etat);
                    if (redemarrageEnCours) {
                        redemarrageEnCours = false;
                        h.postDelayed(() -> { try { ba.enable(); log("Je rallume le Bluetooth"); } catch (Exception e) { } }, 2000);
                    }
                }
                return;
            }
            int st = i.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, -1);
            BluetoothDevice d = i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
            if (st == BluetoothDevice.BOND_BONDED && d != null) {
                final Lien l = liens.get(d.getAddress().toUpperCase(Locale.ROOT));
                if (l != null && l.gatt != null) {
                    log("Jumelé ✔");
                    h.postDelayed(() -> { if (l.gatt != null) l.gatt.discoverServices(); }, 1000);
                }
            }
        }
    };

    // ---------- Échanges avec le panneau ----------
    private void envoyer(String action, String json) {
        new Thread(() -> poster(action, json)).start();
    }

    private static String poster(String action, String json) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(Adresse.base(null) + "/api/appareils/action/" + action).openConnection();
            c.setConnectTimeout(3000); c.setReadTimeout(5000);
            c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            OutputStream os = c.getOutputStream();
            os.write(json.getBytes(Charset.forName("UTF-8"))); os.close();
            InputStream is = c.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096]; int n;
            while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } catch (Exception e) {
            return null;   // panneau pas encore lancé : pas grave
        } finally { if (c != null) c.disconnect(); }
    }

    // Va chercher chaque seconde les commandes du panneau (accepter / refuser un appel) et les donne au bon iPhone
    private volatile String prets = "[]";
    private int tours = 0;
    // Les noms des appareils dans le panneau (« iPhone de … »)
    private void lireNoms() {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(Adresse.base(this) + "/api/appareils/status").openConnection();
            c.setConnectTimeout(3000); c.setReadTimeout(5000);
            InputStream is = c.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096]; int n;
            while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
            JSONObject j = new JSONObject(out.toString("UTF-8"));
            JSONObject res = j.optJSONObject("result");
            JSONArray l = (res != null ? res : j).optJSONArray("appareils");
            if (l != null) for (int i = 0; i < l.length(); i++) {
                JSONObject x = l.getJSONObject(i);
                if (x.has("id") && x.has("nom")) NOMS.put(x.getString("id"), x.getString("nom"));
            }
        } catch (Exception e) { /* panneau pas lancé */ }
        finally { if (c != null) c.disconnect(); }
    }
    private void envoyerJournal() {
        String v = "?";
        try { v = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { }
        poster("pontJournal", donnees(v));
    }
    private void boucleCommandes() {
        while (actif) {
            try {
                Thread.sleep(400);   // assez souvent pour que le volume suive le slider
                if (++tours % 25 == 1) { lireNoms(); envoyerJournal(); }
                if (tours % 25 == 13) h.post(() -> { for (Lien l : liens.values()) if (l.pret()) l.amsRafraichir(); });
                h.post(() -> {
                    majApercu();
                    JSONArray a = new JSONArray();
                    for (Lien l : liens.values()) if (l.pret()) a.put(l.qui);
                    prets = a.toString();
                });
                // Chaque seconde : dit au panneau quels iPhone sont reliés, et ramasse les commandes
                String r = poster("commandes", "{\"prets\":" + prets + "}");
                if (r == null) continue;
                JSONArray l = new JSONObject(r).optJSONArray("result");
                if (l == null) continue;
                for (int i = 0; i < l.length(); i++) {
                    JSONObject o = l.getJSONObject(i);
                    if (o.has("musique")) {
                        final int cmd = o.getInt("musique");
                        final String q = o.optString("qui", "iphone");
                        h.post(() -> { for (Lien x : liens.values()) if (q.equals(x.qui)) { x.amsCommande(cmd); return; } });
                        continue;
                    }
                    final long uid = o.getLong("uid");
                    final boolean pos = "positive".equals(o.optString("action"));
                    final String qui = o.optString("qui", "iphone");
                    h.post(() -> {
                        for (Lien x : liens.values()) if (qui.equals(x.qui)) { x.action(uid, pos); return; }
                        log("Commande pour « " + qui + " » : iPhone pas connecté");
                    });
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            } catch (Exception e) { /* on continue */ }
        }
    }

    @Override public void onDestroy() {
        actif = false;
        if (ecoute != null) ecoute.arreter();
        try { unregisterReceiver(recepteur); } catch (Exception e) { }
        for (Lien l : liens.values()) l.fermer();
        if (serveur != null) serveur.close();
        super.onDestroy();
    }
}
