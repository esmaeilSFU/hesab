package ca.paragenic.hesab;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(SaveFilePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // Back closes what is open in the app (see hesabBack in app.js); with nothing open it leaves the app.
        // Other pages (the privacy policy) go back to the app.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript(
                    "window.hesabBack ? window.hesabBack() : (history.back(), true)",
                    (handled) -> { if (!"true".equals(handled)) moveTaskToBack(true); }
                );
            }
        });
    }
}
