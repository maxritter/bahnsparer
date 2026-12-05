package de.bahnsparer.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class AndroidDbTransportPluginTest {

    @Test
    public void allowsOnlyHttpsDbOfferEndpoints() {
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/angebote/tagesbestpreis"
        ));
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://int.bahn.de/web/api/angebote/fahrplan"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/location/search"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "https://int.bahn.de.example.test/web/api/angebote/fahrplan"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "http://int.bahn.de/web/api/angebote/fahrplan"
        ));
    }
}
