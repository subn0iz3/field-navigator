package io.github.subn0iz3.fieldnavigator;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * The whole app: a WebView running the project's web UI, plus NativeBridge for
 * what a browser cannot do (UDP, multicast, cleartext HTTP to a bare address).
 * No Capacitor or appcompat, deliberately: the native side is small.
 */
public class MainActivity extends Activity {
  private WebView webView;

  @SuppressLint("SetJavaScriptEnabled")
  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);

    // A remote you are looking at should not time out mid-press.
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

    webView = new WebView(this);
    webView.getSettings().setJavaScriptEnabled(true);
    // The pairing itself is kept in SharedPreferences via NativeBridge, not
    // localStorage: storage for a file:// (opaque) origin is not reliably kept.
    webView.getSettings().setDomStorageEnabled(true);
    webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
    // The page scales its fixed 480x800 layout itself; a wide viewport would
    // scale it twice.
    webView.getSettings().setUseWideViewPort(false);
    webView.getSettings().setLoadWithOverviewMode(false);
    webView.getSettings().setSupportZoom(false);
    webView.getSettings().setBuiltInZoomControls(false);
    // The UI is one bundled page. Nothing else may load in the view that
    // holds NativeBridge: a navigation away is dropped, not followed.
    webView.setWebViewClient(new WebViewClient() {
      @Override
      public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        return !request.getUrl().toString().startsWith("file:///android_asset/www/");
      }
    });
    webView.addJavascriptInterface(new NativeBridge(this, webView), "FieldNavNative");

    setContentView(webView);
    webView.loadUrl("file:///android_asset/www/index.html");
  }

  /**
   * Back is the remote's BACK key, not browser history (the UI is one page).
   * The page handles it, and the app exits only when it reports nothing to pop.
   */
  @Override
  public void onBackPressed() {
    webView.evaluateJavascript(
        "(window.__fieldnavBack && window.__fieldnavBack()) ? 'handled' : 'exit'",
        value -> { if (value == null || !value.contains("handled")) finish(); });
  }

  @Override
  protected void onDestroy() {
    if (webView != null) {
      webView.loadUrl("about:blank");
      webView.destroy();
      webView = null;
    }
    super.onDestroy();
  }
}
