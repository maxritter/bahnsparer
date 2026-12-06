package de.bahnsparer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry;
import androidx.test.runner.lifecycle.Stage;
import androidx.test.uiautomator.UiDevice;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.Collection;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Store/device-lab compatible smoke coverage for the real Capacitor WebView.
 *
 * API 36's headless WebView exposes incomplete, changing accessibility subtrees
 * to UIAutomator. These tests therefore own rendered DOM state and validation;
 * the offline Maestro flows own touch input and Android accessibility. Together
 * they cover the real APK without mistaking a platform snapshot bug for an app
 * regression. This class deliberately owns one running app process; authoritative
 * cold-start coverage remains in the Android release gates, which force-stop the
 * app and inspect its PID, crash buffer and historical exit information. No fare
 * request, account flow or user data is changed.
 */
@RunWith(AndroidJUnit4.class)
public class NavigationSmokeTest {
    private static final String PACKAGE = "de.bahnsparer.app";
    private static final long TIMEOUT_MS = 15_000;
    private static final String SEARCH_FORM = "form.card.search";
    private static final String SEARCH_DATES = SEARCH_FORM + " .when-legs";
    private static final String OPEN_DIALOG = "dialog.sheet[open]";
    private static final String ALERT_ROLE = " [role='alert']";
    private static final String TAB_SEARCH = "Suche";
    private static final String TAB_PRICES = "Preise";
    private static final String TAB_JOURNEYS = "Fahrten";
    private static final String SEARCH_ACTION_TEXT = "Preise";
    private static final String ALERTS_SECTION = "section[aria-labelledby='alerts-title']";
    private static final String JOURNEYS_SECTION = "section[aria-labelledby='journeys-title']";
    private static final String ALERTS_HEADING = "Preisalarme";
    private static final String JOURNEYS_HEADING = "Begleitet bis zur Ankunft.";

    @Before
    public void resetToSearch() {
        ensureAppIsRunning();
        completeOnboardingWhenPresent();
        closeOpenDialogWhenPresent();
        openAndAssert(TAB_SEARCH, SEARCH_FORM, "Preise für");
    }

    private static void ensureAppIsRunning() {
        if (findResumedWebView() != null) return;

        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Intent intent = context.getPackageManager().getLaunchIntentForPackage(PACKAGE);
        assertNotNull("The debug app must be installed before the smoke test", intent);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
        // API 36's headless accessibility tree can omit the package root even
        // while MainActivity is resumed. The DOM channel below is the actual
        // test boundary, so wait for that Activity-owned WebView directly.
        waitForResumedWebView();
        assertSearchFormRendered("The search form did not render");
    }

    @Test
    public void primaryNavigationIsReachable() {
        openAndAssert(TAB_PRICES, ALERTS_SECTION, ALERTS_HEADING);
        openAndAssert(TAB_JOURNEYS, JOURNEYS_SECTION, JOURNEYS_HEADING);
        openAndAssert("Profil", "section[aria-labelledby='profile-title']", "Darstellung");
        openAndAssert(TAB_SEARCH, SEARCH_FORM, "Preise für");
    }

    @Test
    public void searchModeSurvivesPrimaryTabRoundTrip() {
        // Both modes label their leg "Hinfahrt" (2026-09 design, 8b); the card
        // type tells them apart: a date card with its input, or the range
        // button that opens the calendar.
        clickSearchModeButton("Fester Tag");
        assertElementAppears(SEARCH_DATES + " .when-day-card", "Fixed-date mode did not show its travel day");
        clickSearchModeButton("Zeitraum");
        assertElementAppears(SEARCH_DATES + " button.when-card", "Range mode did not show its calendar summary");

        openAndAssert(TAB_PRICES, ALERTS_SECTION, ALERTS_HEADING);
        openAndAssert(TAB_JOURNEYS, JOURNEYS_SECTION, JOURNEYS_HEADING);
        openAndAssert(TAB_SEARCH, SEARCH_DATES, "Hinfahrt");
        assertElementAppears(
            SEARCH_DATES + " button.when-card",
            "Range search lost its calendar summary after tab navigation"
        );
        assertElementTextDoesNotContain(
            SEARCH_DATES,
            "Reisetag",
            "Fixed-date controls came back over the flexible search"
        );

        clickElement(SEARCH_FORM + " button[type='submit']", SEARCH_ACTION_TEXT, "Search action is missing");
        // Since 1.21.1 the answer stands above the button, inside the form.
        assertMissingStationsError(
            SEARCH_FORM + ALERT_ROLE,
            "Incomplete search did not stop before a network request"
        );
    }

    @Test
    public void manualAddDialogsRejectMissingStations() {
        openAndAssert(TAB_PRICES, ALERTS_SECTION, ALERTS_HEADING);
        clickElement(
            ALERTS_SECTION + " button[aria-label='Preisalarm hinzufügen']",
            "Neu",
            "Price-alert trigger is missing"
        );
        assertElementTextContains(OPEN_DIALOG, "Reisetage", "Price-alert dialog did not open");
        clickElement(
            OPEN_DIALOG + " .sheet-foot button[type='submit']",
            "Preisalarm anlegen",
            "Price-alert submit action is missing"
        );
        assertMissingStationsError(
            OPEN_DIALOG + ALERT_ROLE,
            "Price-alert dialog accepted an incomplete route"
        );
        closeOpenDialog();

        openAndAssert(TAB_JOURNEYS, JOURNEYS_SECTION, JOURNEYS_HEADING);
        clickElement(
            JOURNEYS_SECTION + " button[aria-label='Fahrt hinzufügen']",
            "Neu",
            "Journey trigger is missing"
        );
        assertElementTextContains(
            OPEN_DIALOG,
            "Buchungs-Link einfügen",
            "Journey dialog did not expose link import"
        );
        clickElement(
            OPEN_DIALOG + " details.add-route-disclosure:last-of-type > summary",
            "Ohne Link",
            "Journey route disclosure is missing"
        );
        clickElement(
            OPEN_DIALOG + " form.add-form button[type='submit']",
            "Verbindungen anzeigen",
            "Journey submit action is missing"
        );
        assertMissingStationsError(
            OPEN_DIALOG + ALERT_ROLE,
            "Journey dialog accepted an incomplete route"
        );
        closeOpenDialog();
    }

    @Test
    public void backgroundRunnerSurvivesStopDuringDispatch() throws Exception {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        String initialPid = device.executeShellCommand("pidof " + PACKAGE).trim();
        assertTrue("The app process must be running before the lifecycle check", !initialPid.isEmpty());

        for (int attempt = 0; attempt < 3; attempt++) {
            String started = evaluateJavascript(
                "(() => { window.__runnerLifecycleProbe = 'pending'; " +
                    "void window.Capacitor.nativePromise(" +
                    "'CapacitorBackgroundRunner', 'dispatchEvent', " +
                    "{ label: 'de.bahnsparer.app.pricecheck', event: 'lifecycleProbe', details: {} }" +
                    ").then(result => { window.__runnerLifecycleProbe = " +
                    "result?.completed === true ? 'resolved' : 'invalid'; })" +
                    ".catch(() => { window.__runnerLifecycleProbe = 'rejected'; }); " +
                    "return window.__runnerLifecycleProbe; })()"
            );
            assertTrue("The Background Runner probe was not pending before stop", started.contains("pending"));

            device.pressHome();
            SystemClock.sleep(250);
            ensureAppIsRunning();
            assertEquals(
                "Stopping the Activity destroyed the app process during a runner dispatch",
                initialPid,
                device.executeShellCommand("pidof " + PACKAGE).trim()
            );
            assertJavascriptEquals(
                "window.__runnerLifecycleProbe",
                "resolved",
                "The in-flight Background Runner probe did not resolve after resume"
            );
            assertSearchFormRendered("The app did not recover after the runner lifecycle round trip");
        }
    }

    private static void completeOnboardingWhenPresent() {
        if (!elementExists("button.onboarding-skip")) return;
        clickElement("button.onboarding-skip", "Überspringen", "Onboarding skip action is missing");
        waitForElementToDisappear(".onboarding", "Onboarding did not close");
    }

    private static WebView waitForResumedWebView() {
        long deadline = SystemClock.uptimeMillis() + TIMEOUT_MS;
        do {
            WebView webView = findResumedWebView();
            if (webView != null) return webView;
            SystemClock.sleep(100);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError("The app Activity did not expose a resumed WebView");
    }

    private static void openAndAssert(String tab, String selector, String expectedText) {
        clickElement(
            "nav.navbar button[role='tab'][aria-label^='" + tab + "']",
            tab,
            tab + " bottom tab is missing"
        );
        assertElementTextContains(
            selector,
            expectedText,
            "Expected text after opening " + tab + ": " + expectedText
        );
    }

    private static void clickSearchModeButton(String expectedText) {
        String result = evaluateJavascript(
            "(() => { const element = [...document.querySelectorAll(" +
                quoteJavascript(SEARCH_FORM + " .when-mode button") +
                ")].find(candidate => (candidate.textContent || \"\").trim() === " +
                quoteJavascript(expectedText) +
                "); if (!element) return \"\"; element.click(); return element.textContent || \"\"; })()"
        );
        assertTrue(
            expectedText + " control is missing",
            result != null && result.contains(expectedText)
        );
    }

    private static void closeOpenDialog() {
        clickElement(
            OPEN_DIALOG + " .sheet-head button[aria-label='Schließen']",
            "Schließen",
            "Dialog cancel action is missing"
        );
        waitForElementToDisappear(OPEN_DIALOG, "Dialog did not close");
    }

    private static void closeOpenDialogWhenPresent() {
        if (!elementExists(OPEN_DIALOG)) return;
        closeOpenDialog();
    }

    private static void assertSearchFormRendered(String failureMessage) {
        assertElementTextContains(SEARCH_FORM, SEARCH_ACTION_TEXT, failureMessage);
    }

    private static void assertMissingStationsError(String selector, String failureMessage) {
        assertElementTextContains(
            selector,
            "Bitte Start- und Zielbahnhof aus der Liste auswählen.",
            failureMessage
        );
    }

    private static void clickElement(String selector, String expectedText, String failureMessage) {
        String result = evaluateJavascript(
            "(() => { const element = document.querySelector(" + quoteJavascript(selector) +
                "); if (!element) return \"\"; element.click(); return element.textContent || " +
                "element.getAttribute(\"aria-label\") || \"\"; })()"
        );
        assertTrue(failureMessage, result != null && result.contains(expectedText));
    }

    private static boolean elementExists(String selector) {
        return "true".equals(evaluateJavascript(
            querySelector(selector) + " !== null"
        ));
    }

    private static void assertElementAppears(String selector, String failureMessage) {
        long deadline = SystemClock.uptimeMillis() + TIMEOUT_MS;
        do {
            if (elementExists(selector)) return;
            SystemClock.sleep(100);
        } while (SystemClock.uptimeMillis() < deadline);
        String context = evaluateJavascript(querySelector(SEARCH_FORM) + "?.outerHTML || document.body.innerText");
        throw new AssertionError(failureMessage + ": no element matches " + selector + "; search context: " + context);
    }

    private static void assertElementTextContains(String selector, String expected, String failureMessage) {
        long deadline = SystemClock.uptimeMillis() + TIMEOUT_MS;
        String actual = null;
        do {
            actual = elementText(selector);
            if (actual != null && actual.contains(expected)) return;
            SystemClock.sleep(100);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError(failureMessage + ": expected DOM text containing " + expected + ", got " + actual);
    }

    private static void assertElementTextDoesNotContain(String selector, String unexpected, String failureMessage) {
        long deadline = SystemClock.uptimeMillis() + TIMEOUT_MS;
        String actual = null;
        do {
            actual = elementText(selector);
            if (actual != null && !actual.contains(unexpected)) return;
            SystemClock.sleep(100);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError(failureMessage + ": unexpected DOM text " + unexpected + " in " + actual);
    }

    private static void waitForElementToDisappear(String selector, String failureMessage) {
        long deadline = SystemClock.uptimeMillis() + TIMEOUT_MS;
        do {
            if (!elementExists(selector)) return;
            SystemClock.sleep(100);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError(failureMessage);
    }

    private static void assertJavascriptEquals(String script, String expected, String failureMessage) {
        long deadline = SystemClock.uptimeMillis() + TIMEOUT_MS;
        String actual = null;
        do {
            actual = evaluateJavascript(script);
            if (quoteJavascript(expected).equals(actual)) return;
            SystemClock.sleep(100);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError(failureMessage + ": expected " + expected + ", got " + actual);
    }

    private static String elementText(String selector) {
        return evaluateJavascript(
            querySelector(selector) + "?.textContent || \"\""
        );
    }

    private static String querySelector(String selector) {
        return "document.querySelector(" + quoteJavascript(selector) + ")";
    }

    private static String quoteJavascript(String value) {
        return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }

    private static String evaluateJavascript(String script) {
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        // The API 36 emulator can briefly pause every Activity when SystemUI is
        // recreated under pressure. That is infrastructure churn, not an app
        // failure; require the same resumed, Activity-owned WebView as startup.
        WebView webView = waitForResumedWebView();

        CountDownLatch resultReady = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> webView.evaluateJavascript(script, value -> {
            result.set(value);
            resultReady.countDown();
        }));
        try {
            assertTrue("The WebView did not return a DOM result", resultReady.await(TIMEOUT_MS, TimeUnit.MILLISECONDS));
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new AssertionError("Interrupted while waiting for the WebView DOM", error);
        }
        return result.get();
    }

    private static WebView findResumedWebView() {
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        AtomicReference<WebView> webView = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> {
            Collection<Activity> activities = ActivityLifecycleMonitorRegistry.getInstance()
                .getActivitiesInStage(Stage.RESUMED);
            for (Activity activity : activities) {
                if (!PACKAGE.equals(activity.getPackageName())) continue;
                WebView candidate = findWebView(activity.getWindow().getDecorView());
                if (candidate != null) {
                    webView.set(candidate);
                    return;
                }
            }
        });
        return webView.get();
    }

    private static WebView findWebView(View view) {
        if (view instanceof WebView) return (WebView) view;
        if (!(view instanceof ViewGroup)) return null;
        ViewGroup group = (ViewGroup) view;
        for (int index = 0; index < group.getChildCount(); index++) {
            WebView candidate = findWebView(group.getChildAt(index));
            if (candidate != null) return candidate;
        }
        return null;
    }
}
