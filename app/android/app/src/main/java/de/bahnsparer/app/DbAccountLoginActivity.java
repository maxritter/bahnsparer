package de.bahnsparer.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;

import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.widget.Toolbar;

/**
 * In-app DB login for devices without an Auth Tab browser.
 *
 * The preferred path is Chrome's Auth Tab (DbAccountAuthPlugin), which hands
 * the dbnav:// redirect straight back to this app. A phone whose only browser
 * is Firefox, Samsung Internet or a de-Googled build has no Auth Tab, and a
 * plain Custom Tab would fire the dbnav:// redirect as an intent that DB
 * Navigator, when installed, also claims. This activity therefore renders
 * accounts.bahn.de in an isolated WebView and intercepts the redirect before
 * Android ever sees it. Reported from a Pixel 4a on Android 13 (2026-09-07):
 * "Bei der Wahl dieser Option muesste doch erst mal eine Frage nach dem
 * Benutzer und dem Passwort erfolgen" - the login page never opened.
 *
 * The WebView shares nothing with the app's own WebView or with the browser:
 * cookies and DOM storage are wiped before and after every login, so DB's
 * session never outlives the OAuth code exchange. Only https navigations are
 * loaded; the dbnav:// callback is returned as the activity result and every
 * other scheme is dropped.
 */
public final class DbAccountLoginActivity extends AppCompatActivity {

    /** The pinned DB authorization URL, validated by the plugin before launch. */
    static final String EXTRA_AUTHORIZATION_URL = "de.bahnsparer.app.DB_AUTHORIZATION_URL";
    /** The custom scheme whose navigation ends the login. */
    static final String EXTRA_CALLBACK_SCHEME = "de.bahnsparer.app.DB_CALLBACK_SCHEME";

    private WebView webView;

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent launch = getIntent();
        String url = launch == null ? null : launch.getStringExtra(EXTRA_AUTHORIZATION_URL);
        String callbackScheme = launch == null ? null : launch.getStringExtra(EXTRA_CALLBACK_SCHEME);
        if (url == null || callbackScheme == null) {
            setResult(Activity.RESULT_CANCELED);
            finish();
            return;
        }

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setFitsSystemWindows(true);

        Toolbar toolbar = new Toolbar(this);
        toolbar.setTitle(R.string.db_login_title);
        toolbar.setSubtitle(Uri.parse(url).getHost());
        toolbar.setNavigationIcon(androidx.appcompat.R.drawable.abc_ic_clear_material);
        toolbar.setNavigationContentDescription(R.string.db_login_cancel);
        toolbar.setNavigationOnClickListener(view -> cancel());
        root.addView(toolbar, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(false);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return intercept(request.getUrl(), callbackScheme);
            }
        });
        root.addView(webView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f
        ));
        setContentView(root);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack();
                else cancel();
            }
        });

        // The manifest keeps this activity alive across rotation and theme
        // changes, so the page is loaded exactly once, on a clean slate.
        clearWebData();
        webView.loadUrl(url);
    }

    /**
     * The callback scheme ends the login and is never handed to Android; only
     * https pages continue in the WebView. Anything else (intent://, mailto:,
     * tel:) is dropped so the login cannot escape into another app.
     */
    private boolean intercept(@NonNull Uri target, @NonNull String callbackScheme) {
        String scheme = target.getScheme();
        if (callbackScheme.equalsIgnoreCase(scheme)) {
            finishWith(Activity.RESULT_OK, new Intent().setData(target));
            return true;
        }
        return !"https".equalsIgnoreCase(scheme);
    }

    private void cancel() {
        finishWith(Activity.RESULT_CANCELED, null);
    }

    private void finishWith(int resultCode, @Nullable Intent data) {
        clearWebData();
        if (data == null) setResult(resultCode);
        else setResult(resultCode, data);
        finish();
    }

    /** No DB session survives the login: cookies and storage are wiped every time. */
    private void clearWebData() {
        CookieManager cookies = CookieManager.getInstance();
        cookies.removeAllCookies(null);
        cookies.flush();
        WebStorage.getInstance().deleteAllData();
        if (webView != null) {
            webView.clearCache(true);
            webView.clearHistory();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
