package de.bahnsparer.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.net.Uri;

import androidx.test.ext.junit.runners.AndroidJUnit4;

import org.junit.Test;
import org.junit.runner.RunWith;

/** Regression coverage for both native OAuth trust boundaries. */
@RunWith(AndroidJUnit4.class)
public final class DbAccountAuthPluginTest {

    @Test
    public void acceptsOnlyThePinnedAuthorizationEndpointAndRedirect() {
        String valid = "https://accounts.bahn.de/auth/realms/db/protocol/openid-connect/auth"
            + "?client_id=kf_mobile"
            + "&redirect_uri=dbnav%3A%2F%2Fdbnavigator.bahn.de%2Flogin%2Fsuccess";

        assertTrue(DbAccountAuthPlugin.isAuthorizationUri(Uri.parse(valid)));
        assertFalse(DbAccountAuthPlugin.isAuthorizationUri(Uri.parse(valid.replace("https://", "http://"))));
        assertFalse(DbAccountAuthPlugin.isAuthorizationUri(Uri.parse(valid.replace(
            "accounts.bahn.de",
            "accounts.bahn.de.attacker.example"
        ))));
        assertFalse(DbAccountAuthPlugin.isAuthorizationUri(Uri.parse(valid.replace(
            "%2Flogin%2Fsuccess",
            "%2Flogin%2Fback"
        ))));
        assertFalse(DbAccountAuthPlugin.isAuthorizationUri(Uri.parse(valid.replace(
            "accounts.bahn.de/",
            "accounts.bahn.de:443/"
        ))));
        assertFalse(DbAccountAuthPlugin.isAuthorizationUri(Uri.parse(
            valid + "&redirect_uri=dbnav%3A%2F%2Fdbnavigator.bahn.de%2Flogin%2Fsuccess"
        )));
    }

    @Test
    public void acceptsOnlyExactDbNavigatorCallbacks() {
        assertTrue(DbAccountAuthPlugin.isCallbackUri(Uri.parse(
            "dbnav://dbnavigator.bahn.de/login/success?code=ok&state=expected"
        )));
        assertTrue(DbAccountAuthPlugin.isCallbackUri(Uri.parse(
            "dbnav://dbnavigator.bahn.de/login/back?state=expected"
        )));
        assertFalse(DbAccountAuthPlugin.isCallbackUri(Uri.parse(
            "https://dbnavigator.bahn.de/login/success?code=ok"
        )));
        assertFalse(DbAccountAuthPlugin.isCallbackUri(Uri.parse(
            "dbnav://attacker.example/login/success?code=ok"
        )));
        assertFalse(DbAccountAuthPlugin.isCallbackUri(Uri.parse(
            "dbnav://dbnavigator.bahn.de/login/success/extra?code=ok"
        )));
        assertFalse(DbAccountAuthPlugin.isCallbackUri(Uri.parse(
            "dbnav://attacker@dbnavigator.bahn.de/login/success?code=ok"
        )));
        assertFalse(DbAccountAuthPlugin.isCallbackUri(Uri.parse(
            "dbnav://dbnavigator.bahn.de:443/login/success?code=ok"
        )));
        assertFalse(DbAccountAuthPlugin.isCallbackUri(Uri.parse(
            "dbnav://dbnavigator.bahn.de/login/success?code=ok#ignored"
        )));
    }
}
