package ca.panneau.pont;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;

/**
 * Commande vocale « Hé iPad » : écoute le micro sans arrêt avec la reconnaissance vocale d'Android (français)
 * et envoie chaque phrase entendue au panneau (/api/voix/action/entendu). C'est la page du panneau
 * qui cherche « Hé iPad » et fait la commande : on peut donc l'améliorer sans réinstaller l'appli.
 * Le panneau répond { actif } : quand la commande vocale est fermée dans les Réglages, on n'écoute plus.
 */
class Ecoute implements RecognitionListener {
    static final String URL_VOIX = "http://127.0.0.1:8080/api/voix/action/entendu";
    static volatile String etat = "";

    private final Context ctx;
    private final Handler h = new Handler(Looper.getMainLooper());
    private final AudioManager am;
    private SpeechRecognizer sr;
    private volatile boolean voulu = false;     // le panneau veut qu'on écoute
    private boolean enCours = false;            // une écoute est lancée
    private boolean sonCoupe = false;
    private int erreursDeSuite = 0;
    private boolean fini = false;
    private final String version;

    Ecoute(Context c) {
        ctx = c.getApplicationContext();
        am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        String v = "?";
        try { v = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName; } catch (Exception e) { }
        version = v;
    }

    void demarrer() {
        new Thread(this::boucleNouvelles, "voix").start();
    }

    void arreter() {
        fini = true; voulu = false;
        h.post(() -> { arreterEcoute(); remettreSon(); });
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
            JSONObject r = new JSONObject(out.toString("UTF-8")).optJSONObject("result");
            boolean actif = r != null && r.optBoolean("actif", false);
            if (actif != voulu) {
                voulu = actif;
                h.post(() -> { if (voulu) commencer(); else { arreterEcoute(); remettreSon(); dire("Fermée dans le panneau"); } });
            } else if (actif && !enCours) h.post(this::commencer);   // au cas où l'écoute se serait arrêtée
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
        if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
            dire("Pas de reconnaissance vocale : installe l'appli Google (voir le guide)");
            return;
        }
        if (sr == null) {
            sr = SpeechRecognizer.createSpeechRecognizer(ctx);
            sr.setRecognitionListener(this);
        }
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "fr-CA");
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "fr-CA");
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5);
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
        i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.getPackageName());
        // Si le français hors connexion est installé, Google l'utilise (plus rapide, rien n'est envoyé sur Internet)
        i.putExtra("android.speech.extra.PREFER_OFFLINE", true);
        couperSon();
        enCours = true;
        try { sr.startListening(i); }
        catch (Exception e) { enCours = false; recommencer(2000, true); }
    }

    private void arreterEcoute() {
        enCours = false;
        h.removeCallbacksAndMessages(null);
        if (sr != null) { try { sr.cancel(); sr.destroy(); } catch (Exception e) { } sr = null; }
    }

    private void recommencer(long delai, boolean neuf) {
        enCours = false;
        if (neuf && sr != null) { try { sr.destroy(); } catch (Exception e) { } sr = null; }
        h.postDelayed(this::commencer, delai);
    }

    // Le « bip » de Google à chaque début et fin d'écoute : on coupe les sons du système pendant qu'on écoute.
    // La musique (la voix du panneau) n'est coupée qu'un instant au démarrage, et seulement si rien ne joue.
    private void couperSon() {
        if (am == null) return;
        try {
            if (!sonCoupe) { muet(AudioManager.STREAM_SYSTEM, true); muet(AudioManager.STREAM_NOTIFICATION, true); sonCoupe = true; }
            if (!am.isMusicActive()) {
                muet(AudioManager.STREAM_MUSIC, true);
                h.postDelayed(() -> muet(AudioManager.STREAM_MUSIC, false), 700);
            }
        } catch (Exception e) { }
    }

    private void remettreSon() {
        if (am == null || !sonCoupe) return;
        try { muet(AudioManager.STREAM_SYSTEM, false); muet(AudioManager.STREAM_NOTIFICATION, false); muet(AudioManager.STREAM_MUSIC, false); } catch (Exception e) { }
        sonCoupe = false;
    }

    @SuppressWarnings("deprecation")
    private void muet(int flux, boolean oui) {
        if (Build.VERSION.SDK_INT >= 23) am.adjustStreamVolume(flux, oui ? AudioManager.ADJUST_MUTE : AudioManager.ADJUST_UNMUTE, 0);
        else am.setStreamMute(flux, oui);
    }

    // ---------- Ce que la reconnaissance vocale nous dit ----------
    @Override public void onReadyForSpeech(Bundle b) { erreursDeSuite = 0; dire("J'écoute « Hé iPad »"); }
    @Override public void onBeginningOfSpeech() { }
    @Override public void onRmsChanged(float db) { }
    @Override public void onBufferReceived(byte[] b) { }
    @Override public void onEndOfSpeech() { }
    @Override public void onPartialResults(Bundle b) { }
    @Override public void onEvent(int type, Bundle b) { }

    @Override public void onResults(Bundle b) {
        ArrayList<String> l = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (l != null && !l.isEmpty()) {
            final JSONArray a = new JSONArray();
            for (String s : l) a.put(s);
            new Thread(() -> envoyer(a)).start();
        }
        recommencer(150, false);
    }

    @Override public void onError(int code) {
        switch (code) {
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                recommencer(150, false); return;              // rien entendu : on recommence tout de suite
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                enCours = false; dire("Le micro n'est pas permis : ouvre Pont iPhone et accepte"); return;
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
            case SpeechRecognizer.ERROR_SERVER:
                dire("Pas d'Internet pour la reconnaissance vocale (installe le français hors connexion)");
                recommencer(Math.min(30000, 3000L * ++erreursDeSuite), true); return;
            case SpeechRecognizer.ERROR_AUDIO:
                dire("Le micro est occupé par une autre appli");
                recommencer(Math.min(30000, 3000L * ++erreursDeSuite), true); return;
            default:   // ERROR_RECOGNIZER_BUSY, ERROR_CLIENT… : on refait un nouvel outil
                recommencer(Math.min(30000, 500L * ++erreursDeSuite), true);
        }
    }
}
