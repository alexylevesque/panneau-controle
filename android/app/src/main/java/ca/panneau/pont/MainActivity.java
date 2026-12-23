package ca.panneau.pont;

import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;

// Écran de l'appli : une page dans le style du panneau (assets/pont.html) qui montre l'état du pont.
public class MainActivity extends Activity {
    private WebView web;

    // Ce que la page peut demander à l'appli
    public class Pont {
        @JavascriptInterface public String donnees() {
            String v = "";
            try { v = getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { }
            return PontService.donnees(v);
        }
        @JavascriptInterface public void oublier() { PontService.oublier(MainActivity.this); }

        // Mise à jour : le panneau (sur la même tablette) garde la dernière version téléchargée de GitHub.
        // Renvoie { actuelle, code, nom, pret } ou { erreur }.
        @JavascriptInterface public String verifierMaj() {
            try {
                int actuelle = getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
                org.json.JSONObject o = new org.json.JSONObject(lire(Adresse.base(MainActivity.this) + "/api/appareils/action/pontMaj", "{\"verifier\":true}"));
                org.json.JSONObject r = o.optJSONObject("result");
                if (r == null) r = new org.json.JSONObject();
                r.put("actuelle", actuelle);
                return r.toString();
            } catch (Exception e) {
                return "{\"erreur\":\"Panneau injoignable\"}";
            }
        }
        @JavascriptInterface public void installerMaj() {
            if (majEtat.startsWith("Téléchargement")) return;
            majEtat = "Téléchargement…";
            new Thread(new Runnable() { public void run() { telechargerEtInstaller(); } }).start();
        }
        @JavascriptInterface public String etatMaj() { return majEtat; }
        @JavascriptInterface public String adresse() { return Adresse.base(MainActivity.this); }
        @JavascriptInterface public String changerAdresse(String a) { return Adresse.changer(MainActivity.this, a); }
        // Vérifie qu'un panneau répond à cette adresse
        @JavascriptInterface public boolean tester(String a) {
            try { lire(a + "/api/plugins", null); return true; } catch (Exception e) { return false; }
        }
    }

    static volatile String majEtat = "";

    static String lire(String adresse, String corps) throws Exception {
        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(adresse).openConnection();
        c.setConnectTimeout(5000); c.setReadTimeout(10000);
        if (corps != null) {
            c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.getOutputStream().write(corps.getBytes("UTF-8"));
        }
        java.io.InputStream in = c.getInputStream();
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] b = new byte[8192]; int n;
        while ((n = in.read(b)) > 0) out.write(b, 0, n);
        in.close(); c.disconnect();
        return out.toString("UTF-8");
    }

    void telechargerEtInstaller() {
        try {
            java.io.File dossier = getExternalFilesDir(null);
            if (dossier == null) dossier = getExternalCacheDir();
            java.io.File f = new java.io.File(dossier, "pont-iphone.apk");
            java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(Adresse.base(this) + "/pont/pont-iphone.apk").openConnection();
            c.setConnectTimeout(5000); c.setReadTimeout(20000);
            if (c.getResponseCode() != 200) throw new Exception("pas d'APK sur le panneau (" + c.getResponseCode() + ")");
            int total = c.getContentLength(), recu = 0, n;
            java.io.InputStream in = c.getInputStream();
            java.io.FileOutputStream out = new java.io.FileOutputStream(f);
            byte[] b = new byte[16384];
            while ((n = in.read(b)) > 0) {
                out.write(b, 0, n); recu += n;
                if (total > 0) majEtat = "Téléchargement… " + (recu * 100L / total) + " %";
            }
            out.close(); in.close(); c.disconnect();
            f.setReadable(true, false);
            majEtat = "Installation…";
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(android.net.Uri.fromFile(f), "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Exception e) {
            majEtat = "Erreur : " + e.getMessage();
        }
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        Adresse.base(this);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(11, 16, 32));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        web.setWebChromeClient(new WebChromeClient());   // pour que confirm() fonctionne
        web.addJavascriptInterface(new Pont(), "Pont");
        web.loadUrl("file:///android_asset/pont.html");
        setContentView(web);

        BluetoothAdapter ba = BluetoothAdapter.getDefaultAdapter();
        if (ba != null && !ba.isEnabled()) startActivity(new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE));
        // Android 6 : la recherche des AirPods demande la permission de localisation,
        // et la commande vocale « Hey Jarvis » demande le micro
        if (android.os.Build.VERSION.SDK_INT >= 23) {
            java.util.ArrayList<String> manque = new java.util.ArrayList<>();
            for (String p : new String[] { android.Manifest.permission.ACCESS_COARSE_LOCATION, android.Manifest.permission.RECORD_AUDIO })
                if (checkSelfPermission(p) != android.content.pm.PackageManager.PERMISSION_GRANTED) manque.add(p);
            if (!manque.isEmpty()) requestPermissions(manque.toArray(new String[0]), 1);
        }
        PontService.demarrer(this);
    }

    @Override public void onRequestPermissionsResult(int code, String[] p, int[] r) {
        // On relance le service pour qu'il recommence la recherche des AirPods
        stopService(new Intent(this, PontService.class));
        PontService.demarrer(this);
    }

    @Override protected void onDestroy() {
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }
}
