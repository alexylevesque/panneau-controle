package ca.panneau.pont;

import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;

import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Micro de « Hey Jarvis » : envoie le son de la tablette au panneau, sans arrêt (/f/voix/micro).
 * C'est le panneau (sur la Z200) qui reconnaît « Hey Jarvis » et comprend la suite : la tablette ne calcule rien.
 * Aux 5 secondes, on demande au panneau s'il veut le son : quand la commande vocale est fermée dans
 * les Réglages, le micro se ferme.
 */
class Ecoute {
    static volatile String etat = "";
    private static final int HZ = 16000;
    private static final int MORCEAU = HZ / 10 * 2;   // 100 ms de son (16 bits)

    private final Context ctx;
    private volatile boolean voulu = false;     // le panneau veut le son
    private volatile boolean fini = false;
    private volatile HttpURLConnection envoi;   // l'envoi du son en cours
    private volatile long dernierEnvoi = 0;
    private final String version;

    Ecoute(Context c) {
        ctx = c.getApplicationContext();
        String v = "?";
        try { v = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName; } catch (PackageManager.NameNotFoundException e) { PontService.log("Voix : version inconnue"); }
        version = v;
    }

    void demarrer() {
        new Thread(this::boucleNouvelles, "voix").start();
        new Thread(this::boucleMicro, "micro").start();
    }

    void arreter() { fini = true; voulu = false; }

    private void dire(String e) {
        if (!e.equals(etat)) PontService.log("Voix : " + e);
        etat = e;
    }

    private void dormir(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); fini = true; }
    }

    // Toutes les 5 secondes : donne des nouvelles au panneau et apprend s'il faut envoyer le son
    private void boucleNouvelles() {
        while (!fini) {
            try {
                JSONObject o = new JSONObject().put("etat", etat).put("version", version).put("flux", true);
                String rep = MainActivity.lire(Adresse.base(null) + "/api/voix/action/entendu", o.toString());
                JSONObject r = new JSONObject(rep).optJSONObject("result");
                voulu = r != null && r.optBoolean("actif", false);
                if (!voulu) dire("Fermée dans le panneau");
                debloquer();
            } catch (Exception e) {
                // panneau pas joignable : on réessaie au prochain tour
                etat = "Panneau injoignable";
            }
            dormir(5000);
        }
    }

    // Le Wi-Fi a coupé puis est revenu : l'ancien envoi peut rester pris longtemps, on le ferme pour repartir
    private void debloquer() {
        HttpURLConnection c = envoi;
        if (c != null && System.currentTimeMillis() - dernierEnvoi > 8000) c.disconnect();
    }

    private void boucleMicro() {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO);
        while (!fini) {
            if (!voulu) { dormir(1000); continue; }
            if (Build.VERSION.SDK_INT >= 23 && ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                dire("Le micro n'est pas permis : ouvre Pont iPhone et accepte");
                dormir(5000);
                continue;
            }
            try { envoyerMicro(); } catch (Exception e) { dire("Micro coupé (" + e.getMessage() + "), nouvel essai…"); }
            if (voulu) dormir(3000);
        }
    }

    // Ouvre le micro et envoie le son tant que le panneau le veut. Une erreur fait tout recommencer.
    private void envoyerMicro() throws IOException {
        int min = AudioRecord.getMinBufferSize(HZ, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        // 2 secondes de réserve : un petit accroc du Wi-Fi ne perd pas de son
        AudioRecord micro = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, HZ,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, HZ * 2 * 2));
        HttpURLConnection c = null;
        try {
            if (micro.getState() != AudioRecord.STATE_INITIALIZED) throw new IOException("le micro refuse de s'ouvrir");
            c = (HttpURLConnection) new URL(Adresse.base(null) + "/f/voix/micro?source=tablette").openConnection();
            c.setConnectTimeout(5000); c.setReadTimeout(5000);
            c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/octet-stream");
            c.setChunkedStreamingMode(MORCEAU);
            dernierEnvoi = System.currentTimeMillis();
            envoi = c;
            OutputStream os = c.getOutputStream();
            micro.startRecording();
            if (micro.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IOException("le micro est déjà pris par une autre appli");
            dire("Le micro envoie le son");
            byte[] son = new byte[MORCEAU];
            while (voulu && !fini) {
                int n = micro.read(son, 0, son.length);
                if (n <= 0) throw new IOException("le micro ne donne plus de son");
                os.write(son, 0, n);
                os.flush();
                dernierEnvoi = System.currentTimeMillis();
            }
            os.close();
        } finally {
            envoi = null;
            micro.release();
            if (c != null) c.disconnect();
        }
    }
}
