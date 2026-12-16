package ca.panneau.pont;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        // On ne réagit qu'au démarrage de la tablette, envoyé par le système
        if (i == null || !Intent.ACTION_BOOT_COMPLETED.equals(i.getAction())) return;
        PontService.demarrer(c);
    }
}
