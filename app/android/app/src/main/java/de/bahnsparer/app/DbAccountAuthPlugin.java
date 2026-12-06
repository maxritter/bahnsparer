package de.bahnsparer.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultCaller;
import androidx.activity.result.ActivityResultLauncher;
import androidx.browser.auth.AuthTabIntent;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsService;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Native DB OAuth and Android-Keystore-backed refresh-token storage. */
@CapacitorPlugin(name = "DbAccountAuth")
public final class DbAccountAuthPlugin extends Plugin {

    private static final String AUTHORIZATION_HOST = "accounts.bahn.de";
    // The redirect paths are a fixed per-build allowlist from app/build.gradle.
    private static final String AUTHORIZATION_PATH = BuildConfig.DB_AUTH_AUTHORIZATION_PATH;
    private static final String CALLBACK_SCHEME = "dbnav";
    private static final String CALLBACK_HOST = "dbnavigator.bahn.de";
    private static final String CALLBACK_PATH = BuildConfig.DB_AUTH_CALLBACK_PATH;
    private static final String CALLBACK_CANCEL_PATH = BuildConfig.DB_AUTH_CALLBACK_CANCEL_PATH;
    private static final String REFRESH_TOKEN_KEY = "db-account.refresh-token";
    private static final String SECURE_STORAGE_FAILED_MESSAGE = "The secure DB account storage is unavailable.";
    private static final String SECURE_STORAGE_FAILED_CODE = "DB_AUTH_SECURE_STORAGE_FAILED";

    private EncryptedSecretStore secrets;
    private ActivityResultLauncher<Intent> authTabLauncher;
    private PluginCall pendingAuthorizationCall;
    private boolean authenticationOpen;

    @Override
    public void load() {
        secrets = new EncryptedSecretStore(getContext());
        if (getActivity() instanceof ActivityResultCaller) {
            authTabLauncher = AuthTabIntent.registerActivityResultLauncher(
                (ActivityResultCaller) getActivity(),
                this::authorizationResult
            );
        }
    }

    @PluginMethod
    public void authorize(PluginCall call) {
        String url = call.getString("url");
        String callbackScheme = call.getString("callbackScheme");
        Uri authorization = url == null ? null : Uri.parse(url);
        if (!CALLBACK_SCHEME.equals(callbackScheme) || !isAuthorizationUri(authorization)) {
            call.reject("The DB account authorization request is invalid.", "DB_AUTH_INVALID_REQUEST");
            return;
        }
        getBridge().executeOnMainThread(() -> startAuthorization(call, authorization));
    }

    /**
     * Chrome's Auth Tab when any installed browser offers one, otherwise the
     * in-app WebView login. Until 1.16.2 only the DEFAULT browser was asked,
     * and a phone whose default is Firefox or Samsung Internet failed with
     * "Die Anmeldung konnte nicht abgeschlossen werden" before any login page
     * appeared - even with Chrome installed beside it (user report, Pixel 4a,
     * 2026-09-07).
     */
    private void startAuthorization(PluginCall call, Uri authorization) {
        if (authenticationOpen) {
            call.reject("A DB account login is already open.", "DB_AUTH_ALREADY_OPEN");
            return;
        }

        String provider = authTabLauncher == null ? null : authTabProvider();
        if (provider == null) {
            startInAppLogin(call, authorization);
            return;
        }

        AuthTabIntent authTab = new AuthTabIntent.Builder()
            .setEphemeralBrowsingEnabled(false)
            .build();
        // Launch only the provider whose Auth Tab capability was checked. This
        // prevents Android from falling back to a generic VIEW handler.
        authTab.intent.setPackage(provider);
        authenticationOpen = true;
        pendingAuthorizationCall = call;
        try {
            authTab.launch(authTabLauncher, authorization, CALLBACK_SCHEME);
        } catch (ActivityNotFoundException error) {
            clearAuthorization();
            startInAppLogin(call, authorization);
        } catch (IllegalStateException | SecurityException error) {
            clearAuthorization();
            call.reject("DB account authorization could not be started.", "DB_AUTH_START_FAILED");
        }
    }

    /**
     * The first installed Custom Tabs provider that declares Auth Tab support,
     * the default browser first. Null when none does.
     */
    private String authTabProvider() {
        Context context = getContext();
        String preferred = CustomTabsClient.getPackageName(context, null);
        if (preferred != null && CustomTabsClient.isAuthTabSupported(context, preferred)) {
            return preferred;
        }
        PackageManager packageManager = context.getPackageManager();
        List<ResolveInfo> services = packageManager.queryIntentServices(
            new Intent(CustomTabsService.ACTION_CUSTOM_TABS_CONNECTION),
            0
        );
        for (ResolveInfo service : services) {
            if (service.serviceInfo == null) continue;
            String candidate = service.serviceInfo.packageName;
            if (candidate != null && CustomTabsClient.isAuthTabSupported(context, candidate)) {
                return candidate;
            }
        }
        return null;
    }

    /** The WebView fallback; its result arrives in {@link #inAppLoginResult}. */
    private void startInAppLogin(PluginCall call, Uri authorization) {
        Intent login = new Intent(getContext(), DbAccountLoginActivity.class)
            .putExtra(DbAccountLoginActivity.EXTRA_AUTHORIZATION_URL, authorization.toString())
            .putExtra(DbAccountLoginActivity.EXTRA_CALLBACK_SCHEME, CALLBACK_SCHEME);
        authenticationOpen = true;
        try {
            startActivityForResult(call, login, "inAppLoginResult");
        } catch (ActivityNotFoundException | IllegalStateException | SecurityException error) {
            clearAuthorization();
            call.reject("DB account authorization could not be started.", "DB_AUTH_START_FAILED");
        }
    }

    @ActivityCallback
    private void inAppLoginResult(PluginCall call, ActivityResult result) {
        clearAuthorization();
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            call.reject("DB account authorization was cancelled.", "DB_AUTH_CANCELLED");
            return;
        }
        resolveCallback(call, data.getData());
    }

    private void authorizationResult(AuthTabIntent.AuthResult result) {
        PluginCall call = pendingAuthorizationCall;
        clearAuthorization();
        if (call == null) return;

        if (result.resultCode == AuthTabIntent.RESULT_CANCELED) {
            call.reject("DB account authorization was cancelled.", "DB_AUTH_CANCELLED");
            return;
        }
        if (result.resultCode != AuthTabIntent.RESULT_OK) {
            call.reject(
                "The browser did not complete the DB account login.",
                "DB_AUTH_UNSUPPORTED"
            );
            return;
        }
        resolveCallback(call, result.resultUri);
    }

    /** Both login paths end here: only the exact DB Navigator callback is handed to JavaScript. */
    private static void resolveCallback(PluginCall call, Uri callback) {
        if (!isCallbackUri(callback)) {
            call.reject("The DB account authorization callback is invalid.", "DB_AUTH_INVALID_CALLBACK");
            return;
        }
        JSObject response = new JSObject();
        response.put("url", callback.toString());
        call.resolve(response);
    }

    private void clearAuthorization() {
        authenticationOpen = false;
        pendingAuthorizationCall = null;
    }

    @PluginMethod
    public void readSecret(PluginCall call) {
        String key = call.getString("key");
        if (!isSupportedKey(key)) {
            rejectUnsupportedKey(call);
            return;
        }
        try {
            String value = secrets.read(key);
            JSObject response = new JSObject();
            if (value != null) response.put("value", value);
            call.resolve(response);
        } catch (GeneralSecurityException | IOException | IllegalArgumentException error) {
            rejectStorageFailure(call);
        }
    }

    @PluginMethod
    public void writeSecret(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (!isSupportedKey(key)) {
            rejectUnsupportedKey(call);
            return;
        }
        if (value == null || value.isEmpty()) {
            call.reject("The DB account secret is invalid.", "DB_AUTH_INVALID_SECRET");
            return;
        }
        try {
            secrets.write(key, value);
            call.resolve();
        } catch (GeneralSecurityException | IOException | IllegalArgumentException error) {
            rejectStorageFailure(call);
        }
    }

    @PluginMethod
    public void deleteSecrets(PluginCall call) {
        JSArray keys = call.getArray("keys");
        if (keys == null) {
            rejectUnsupportedKey(call);
            return;
        }
        Set<String> unique = new HashSet<>();
        try {
            for (int index = 0; index < keys.length(); index++) {
                Object value = keys.get(index);
                if (!(value instanceof String) || !isSupportedKey((String) value)) {
                    rejectUnsupportedKey(call);
                    return;
                }
                unique.add((String) value);
            }
            secrets.delete(unique);
            call.resolve();
        } catch (JSONException | IOException error) {
            rejectStorageFailure(call);
        }
    }

    static boolean isAuthorizationUri(Uri uri) {
        if (!hasExactOrigin(uri, "https", AUTHORIZATION_HOST)) return false;
        if (!AUTHORIZATION_PATH.equals(uri.getPath())) return false;
        return hasOnlyCallbackRedirect(uri);
    }

    static boolean isCallbackUri(Uri uri) {
        if (!hasExactOrigin(uri, CALLBACK_SCHEME, CALLBACK_HOST)) return false;
        return CALLBACK_PATH.equals(uri.getPath()) || CALLBACK_CANCEL_PATH.equals(uri.getPath());
    }

    /** Scheme and authority match exactly and the URI carries no fragment. */
    private static boolean hasExactOrigin(Uri uri, String scheme, String host) {
        if (uri == null || uri.getFragment() != null) return false;
        return scheme.equalsIgnoreCase(uri.getScheme()) && hasExactAuthority(uri, host);
    }

    private static boolean hasOnlyCallbackRedirect(Uri uri) {
        if (uri.getQueryParameters("redirect_uri").size() != 1) return false;
        return (CALLBACK_SCHEME + "://" + CALLBACK_HOST + CALLBACK_PATH)
            .equals(uri.getQueryParameter("redirect_uri"));
    }

    private static boolean hasExactAuthority(Uri uri, String host) {
        String authority = uri.getEncodedAuthority();
        return authority != null && host.equalsIgnoreCase(authority);
    }

    private static boolean isSupportedKey(String key) {
        return REFRESH_TOKEN_KEY.equals(key);
    }

    private static void rejectUnsupportedKey(PluginCall call) {
        call.reject("The requested DB account secret is not supported.", "DB_AUTH_UNSUPPORTED_SECRET");
    }

    private static void rejectStorageFailure(PluginCall call) {
        call.reject(SECURE_STORAGE_FAILED_MESSAGE, SECURE_STORAGE_FAILED_CODE);
    }

    /**
     * Stores only AES-GCM ciphertext in private SharedPreferences. The
     * non-exportable AES key stays in Android Keystore.
     */
    private static final class EncryptedSecretStore {
        private static final String ANDROID_KEY_STORE = "AndroidKeyStore";
        private static final String KEY_ALIAS = "de.bahnsparer.app.db-account.aes";
        private static final String PREFERENCES_NAME = "db-account-secure";
        private static final String TRANSFORMATION = "AES/GCM/NoPadding";
        private static final int GCM_TAG_BITS = 128;

        private final SharedPreferences preferences;

        EncryptedSecretStore(Context context) {
            preferences = context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE);
        }

        synchronized String read(String key) throws GeneralSecurityException, IOException {
            String encoded = preferences.getString(storageKey(key), null);
            if (encoded == null) return null;
            String[] parts = encoded.split("\\.", 2);
            if (parts.length != 2) throw new GeneralSecurityException("Invalid encrypted value");

            byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
            byte[] ciphertext = Base64.decode(parts[1], Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), new GCMParameterSpec(GCM_TAG_BITS, iv));
            cipher.updateAAD(aad(key));
            byte[] plaintext = cipher.doFinal(ciphertext);
            return new String(plaintext, StandardCharsets.UTF_8);
        }

        synchronized void write(String key, String value) throws GeneralSecurityException, IOException {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
            cipher.updateAAD(aad(key));
            byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            String encoded = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
                + "."
                + Base64.encodeToString(ciphertext, Base64.NO_WRAP);
            if (!preferences.edit().putString(storageKey(key), encoded).commit()) {
                throw new IOException("Encrypted secret could not be stored");
            }
        }

        synchronized void delete(Set<String> keys) throws IOException {
            SharedPreferences.Editor editor = preferences.edit();
            for (String key : keys) editor.remove(storageKey(key));
            if (!editor.commit()) throw new IOException("Encrypted secret could not be deleted");
        }

        private SecretKey getOrCreateKey() throws GeneralSecurityException, IOException {
            KeyStore keyStore = KeyStore.getInstance(ANDROID_KEY_STORE);
            keyStore.load(null);
            java.security.Key existing = keyStore.getKey(KEY_ALIAS, null);
            if (existing instanceof SecretKey) return (SecretKey) existing;

            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEY_STORE);
            generator.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .setKeySize(256)
                .build());
            return generator.generateKey();
        }

        private static byte[] aad(String key) {
            return ("de.bahnsparer.app:" + key).getBytes(StandardCharsets.UTF_8);
        }

        private static String storageKey(String key) {
            // The identifier is not sensitive, but using a fixed storage name
            // keeps even the logical OAuth key out of Preferences inspection.
            return REFRESH_TOKEN_KEY.equals(key) ? "refresh-token" : "unsupported";
        }
    }
}
