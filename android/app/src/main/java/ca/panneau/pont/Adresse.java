package ca.panneau.pont;

import android.content.Context;

// Adresse du panneau. Avant : toujours sur la tablette (127.0.0.1). Maintenant le panneau peut rouler
// sur un serveur (ex. la Z200, http://192.168.2.99:8080) : on la choisit dans l'écran de l'appli.
public class Adresse {
    static final String DEFAUT = "http://127.0.0.1:8080";
    private static volatile String base = null;

    static String base(Context c) {
        if (base == null && c != null) base = c.getApplicationContext().getSharedPreferences("adresse", Context.MODE_PRIVATE).getString("panneau", DEFAUT);
        return base == null ? DEFAUT : base;
    }

    static String changer(Context c, String a) {
        a = a == null ? "" : a.trim();
        if (a.isEmpty()) a = DEFAUT;
        if (!a.startsWith("http://") && !a.startsWith("https://")) a = "http://" + a;
        while (a.endsWith("/")) a = a.substring(0, a.length() - 1);
        if (!a.substring(a.indexOf("//") + 2).contains(":")) a = a + ":8080";
        base = a;
        c.getApplicationContext().getSharedPreferences("adresse", Context.MODE_PRIVATE).edit().putString("panneau", a).apply();
        return a;
    }
}
