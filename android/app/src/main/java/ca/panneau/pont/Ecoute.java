package ca.panneau.pont;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;
import org.vosk.android.RecognitionListener;
import org.vosk.android.SpeechService;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Commande vocale « Hé iPad » : écoute le micro sans arrêt avec Vosk (reconnaissance vocale en français,
 * tout dans l'appli, sans Google ni Internet) et envoie chaque phrase entendue au panneau
 * (/api/voix/action/entendu). C'est la page du panneau qui cherche « Hé iPad » et fait la commande :
 * on peut donc l'améliorer sans réinstaller l'appli.
 * Le panneau répond { actif } : quand la commande vocale est fermée dans les Réglages, on n'écoute plus.
 * Le modèle français (assets/vosk-fr.zip, ajouté par GitHub à la compilation) est décompressé une fois.
 */
class Ecoute implements RecognitionListener {
    static final String URL_VOIX = "http://127.0.0.1:8080/api/voix/action/entendu";
    static final String MODELE_ZIP = "vosk-fr.zip";
    static final int VERSION_MODELE = 1;   // à monter si on change de modèle
    static volatile String etat = "";

    private final Context ctx;
    private final Handler h = new Handler(Looper.getMainLooper());
    private volatile boolean voulu = false;     // le panneau veut qu'on écoute
    private volatile boolean fini = false;
    private volatile boolean preparation = false;
    private volatile Model modele;
    private SpeechService service;
    private Recognizer reco;
    private boolean enCours = false;
    private int erreurs = 0;
    private final String version;

    Ecoute(Context c) {
        ctx = c.getApplicationContext();
        String v = "?";
        try { v = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName; } catch (Exception e) { }
        version = v;
    }

    void demarrer() { new Thread(this::boucleNouvelles, "voix").start(); }

    void arreter() {
        fini = true; voulu = false;
        h.post(this::arreterEcoute);
    }

    private void dire(String e) {
        if (!e.equals(etat)) PontService.log("Voix : " + e);
        etat = e;
    }

    // Toutes les 5 secondes : donne des nouvelles au panneau et apprend s'il faut écouter
    private void boucleNouvelles() {
        while (!fini) {
            envoyer(null);
            try { Thread.sleep(5000); } catch (InterruptedException e) { return; }
        }
    }

    private void envoyer(JSONArray textes) {
        HttpURLConnection c = null;
        try {
            JSONObject o = new JSONObject().put("etat", etat).put("version", version);
            if (textes != null) o.put("textes", textes);
            c = (HttpURLConnection) new URL(URL_VOIX).openConnection();
            c.setConnectTimeout(3000); c.setReadTimeout(5000);
            c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            OutputStream os = c.getOutputStream();
            os.write(o.toString().getBytes("UTF-8")); os.close();
            InputStream is = c.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096]; int n;
            while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
            if (textes != null) return;
            JSONObject r = new JSONObject(out.toString("UTF-8")).optJSONObject("result");
            boolean actif = r != null && r.optBoolean("actif", false);
            if (actif != voulu) {
                voulu = actif;
                h.post(() -> { if (voulu) commencer(); else { arreterEcoute(); dire("Fermée dans le panneau"); } });
            } else if (actif) h.post(this::commencer);   // au cas où l'écoute se serait arrêtée
        } catch (Exception e) {
            // panneau pas encore lancé : on réessaie plus tard
        } finally { if (c != null) c.disconnect(); }
    }

    private void commencer() {
        if (!voulu || enCours || fini) return;
        if (Build.VERSION.SDK_INT >= 23 && ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            dire("Le micro n'est pas permis : ouvre Pont iPhone et accepte");
            return;
        }
        if (modele == null) { preparer(); return; }
        try {
            reco = new Recognizer(modele, 16000.0f);
            reco.setMaxAlternatives(3);
            service = new SpeechService(reco, 16000.0f);
            service.startListening(this);
            enCours = true;
            dire("J'écoute « Hé iPad »");
        } catch (Exception e) {
            dire("Le micro est occupé ou refuse de s'ouvrir (" + e.getMessage() + ")");
            arreterEcoute();
        }
    }

    // Une seule fois : décompresse le modèle français puis le charge (quelques secondes)
    private void preparer() {
        if (preparation) return;
        preparation = true;
        new Thread(() -> {
            try {
                File dossier = new File(ctx.getFilesDir(), "vosk-fr");
                File pret = new File(dossier, ".pret" + VERSION_MODELE);
                if (!pret.exists()) {
                    dire("Installation de la voix française (une seule fois, environ 1 minute)…");
                    supprimer(dossier);
                    decompresser(dossier);
                    pret.createNewFile();
                }
                dire("Chargement de la voix française…");
                modele = new Model(trouverModele(dossier).getAbsolutePath());
                h.post(this::commencer);
            } catch (Throwable e) {
                dire("Voix française impossible à installer : " + e.getMessage());
            } finally { preparation = false; }
        }, "voix-modele").start();
    }

    private void decompresser(File dossier) throws Exception {
        dossier.mkdirs();
        byte[] buf = new byte[65536];
        try (ZipInputStream z = new ZipInputStream(ctx.getAssets().open(MODELE_ZIP))) {
            ZipEntry e;
            while ((e = z.getNextEntry()) != null) {
                File f = new File(dossier, e.getName());
                if (!f.getCanonicalPath().startsWith(dossier.getCanonicalPath())) continue;
                if (e.isDirectory()) { f.mkdirs(); continue; }
                f.getParentFile().mkdirs();
                try (FileOutputStream out = new FileOutputStream(f)) {
                    int n; while ((n = z.read(buf)) > 0) out.write(buf, 0, n);
                }
            }
        }
    }

    // Le zip contient un dossier (vosk-model-small-fr-…) : on prend celui qui a le sous-dossier « am »
    private File trouverModele(File dossier) throws Exception {
        if (new File(dossier, "am").isDirectory()) return dossier;
        File[] l = dossier.listFiles();
        if (l != null) for (File f : l) if (new File(f, "am").isDirectory()) return f;
        throw new Exception("modèle introuvable");
    }

    private static void supprimer(File f) {
        File[] l = f.listFiles();
        if (l != null) for (File x : l) supprimer(x);
        f.delete();
    }

    private void arreterEcoute() {
        enCours = false;
        if (service != null) { try { service.stop(); service.shutdown(); } catch (Exception e) { } service = null; }
        if (reco != null) { try { reco.close(); } catch (Exception e) { } reco = null; }
    }

    // ---------- Ce que Vosk nous dit ----------
    private void recu(String json) {
        try {
            JSONObject o = new JSONObject(json);
            JSONArray a = new JSONArray();
            JSONArray alt = o.optJSONArray("alternatives");
            if (alt != null) for (int i = 0; i < alt.length(); i++) {
                String t = alt.getJSONObject(i).optString("text", "").trim();
                if (!t.isEmpty()) a.put(t);
            } else {
                String t = o.optString("text", "").trim();
                if (!t.isEmpty()) a.put(t);
            }
            if (a.length() > 0) new Thread(() -> envoyer(a)).start();
        } catch (Exception e) { }
    }

    @Override public void onPartialResult(String json) { }
    @Override public void onResult(String json) { erreurs = 0; recu(json); }
    @Override public void onFinalResult(String json) { recu(json); }
    @Override public void onTimeout() { }
    @Override public void onError(Exception e) {
        dire("Erreur du micro : " + e.getMessage());
        arreterEcoute();
        h.postDelayed(this::commencer, Math.min(60000, 5000L * ++erreurs));
    }
}
