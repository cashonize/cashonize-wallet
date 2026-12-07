package com.cashonize.wallet;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // the app's own plugins register before the bridge starts
        registerPlugin(BiometricPlugin.class);
        registerPlugin(WindowBackgroundPlugin.class);
        super.onCreate(savedInstanceState);
        // core's edge-to-edge rather than androidx.activity's EdgeToEdge, which sets the bar icons by
        // the phone's theme again on every rotation and draws a near-white navigation bar on
        // Android 8 and 9; the icons are the app theme's to set (systemBars.ts)
        WindowCompat.enableEdgeToEdge(getWindow());

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge().getWebView();
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    moveTaskToBack(true);
                }
            }
        });
    }
}
