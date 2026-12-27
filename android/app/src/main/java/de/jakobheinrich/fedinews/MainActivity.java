package de.jakobheinrich.fedinews;

import android.os.Bundle;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
import java.net.CookieHandler;
import java.util.Collections;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(FileSaverPlugin.class); // before the bridge is made
        super.onCreate(savedInstanceState);
        // Capacitor's cookie plugin, used or not, puts a cookie jar under every native request
        // of the app: what one website sets would be stored and sent back the next time. The app
        // reads pages as somebody without a history (docs/PRIVACY.md), so there is none. The
        // page's own script runs only after this, and with it the first request.
        CookieHandler.setDefault(null);
        // A WebView tells every website it loads a picture or a player from which app is asking
        // (X-Requested-With). They needn't know.
        if (getBridge() != null && WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
            WebSettingsCompat.setRequestedWithHeaderOriginAllowList(getBridge().getWebView().getSettings(), Collections.emptySet());
        }
    }
}
