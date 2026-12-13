package io.github.jorgemugo.ligapadel;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * App de Android de la liga: abre la misma web que el iPhone (GitHub Pages) a pantalla completa.
 * Los datos son los mismos (repositorio privado de GitHub), así que Android e iPhone están siempre sincronizados
 * y cualquier mejora de la web llega a la app sin reinstalarla.
 */
public class MainActivity extends Activity {

    private WebView web;
    private String home;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        home = BuildConfig.WEB_URL;

        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);          // localStorage: identificador de este móvil y cambios pendientes
        s.setDatabaseEnabled(true);            // IndexedDB: contraseña del grupo recordada (clave no exportable)
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " PadelLigaAndroid/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        WebView.setWebContentsDebuggingEnabled(false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (url.startsWith(home)) return false;          // la propia app
                // Cualquier otro enlace se abre fuera, pero solo si es https o de correo: nunca intent:, file:,
                // javascript: ni otros esquemas que podrían abrir otras apps o archivos del móvil.
                String scheme = request.getUrl().getScheme();
                if ("https".equalsIgnoreCase(scheme) || "mailto".equalsIgnoreCase(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (ActivityNotFoundException ignored) { }
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }
        });

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(home);
    }

    private void showOffline() {
        String html = "<!DOCTYPE html><html lang='es'><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
            + "<style>body{font:17px -apple-system,Roboto,sans-serif;display:flex;min-height:90vh;align-items:center;justify-content:center;"
            + "text-align:center;padding:24px;color:#333;background:#F2F2F7}@media(prefers-color-scheme:dark){body{background:#000;color:#eee}}"
            + "a{display:inline-block;margin-top:18px;padding:12px 22px;border-radius:12px;background:#157A45;color:#fff;text-decoration:none;font-weight:600}</style>"
            + "</head><body><div><div style='font-size:44px'>📡</div><p>" + getString(R.string.sin_conexion) + "</p>"
            + "<a href='" + home + "'>Reintentar</a></div></body></html>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); }

    @Override
    protected void onPause() { web.onPause(); super.onPause(); }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        if (web != null) { web.stopLoading(); web.destroy(); }
        super.onDestroy();
    }
}
