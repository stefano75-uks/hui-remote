package it.huiremote.app;

import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final String LOCAL_NET = "android.permission.ACCESS_LOCAL_NETWORK";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Il telecomando deve restare acceso durante la sessione
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // Android 17+: serve il permesso "rete locale" per parlare con il computer (RTP-MIDI su UDP)
        if (Build.VERSION.SDK_INT >= 37 && checkSelfPermission(LOCAL_NET) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { LOCAL_NET }, 1);
        }
    }
}
