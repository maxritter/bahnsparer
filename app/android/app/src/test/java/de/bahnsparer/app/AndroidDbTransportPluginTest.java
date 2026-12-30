package de.bahnsparer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

public final class AndroidDbTransportPluginTest {

    @Test
    public void allowsAllVendoMobAndDbWebOfferHttpsEndpoints() {
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/angebote/tagesbestpreis"
        ));
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/bahnhofstafel/abfahrt"
        ));
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/bahnhofstafel/ankunft"
        ));
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/location/search"
        ));
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/location/nearby/bytypes"
        ));
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/zuglauf/2%7C%23VN%231"
        ));
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://int.bahn.de/web/api/angebote/fahrplan"
        ));
        assertTrue(AndroidDbTransportPlugin.isAllowedUrl(
            "https://www.bahn.de/web/api/angebote/recon"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/other/path"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/../secret"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de/mob/%2e%2e/secret"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "https://int.bahn.de/web/api/reiseloesung/orte"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "https://app.services-bahn.de:8443/mob/bahnhofstafel/abfahrt"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "https://user@app.services-bahn.de/mob/bahnhofstafel/abfahrt"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "https://int.bahn.de.example.test/web/api/angebote/fahrplan"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "http://app.services-bahn.de/mob/bahnhofstafel/abfahrt"
        ));
        assertFalse(AndroidDbTransportPlugin.isAllowedUrl(
            "http://int.bahn.de/web/api/angebote/fahrplan"
        ));
    }

    @Test
    public void resetSwapsIdleEngineImmediatelyAndShutsDownOldOnce() {
        AtomicInteger created = new AtomicInteger();
        List<String> destroyed = new ArrayList<>();
        AndroidDbTransportPlugin.EnginePool<String> pool =
            new AndroidDbTransportPlugin.EnginePool<>(destroyed::add);

        AndroidDbTransportPlugin.EngineSlot<String> first =
            pool.acquire(() -> "engine-" + created.incrementAndGet());
        pool.release(first);
        assertEquals(0, destroyed.size());

        pool.reset();
        pool.reset();
        assertEquals(List.of("engine-1"), destroyed);

        AndroidDbTransportPlugin.EngineSlot<String> second =
            pool.acquire(() -> "engine-" + created.incrementAndGet());
        assertNotSame(first.engine, second.engine);
        assertEquals("engine-2", second.engine);
        pool.release(second);
    }

    @Test
    public void resetDrainsInFlightRequestsBeforeDestroyingRetiredEngine() {
        AtomicInteger created = new AtomicInteger();
        List<String> destroyed = new ArrayList<>();
        AndroidDbTransportPlugin.EnginePool<String> pool =
            new AndroidDbTransportPlugin.EnginePool<>(destroyed::add);

        AndroidDbTransportPlugin.EngineSlot<String> req1 =
            pool.acquire(() -> "engine-" + created.incrementAndGet());
        AndroidDbTransportPlugin.EngineSlot<String> req2 =
            pool.acquire(() -> "engine-" + created.incrementAndGet());
        assertSame(req1.engine, req2.engine);

        // Reset while two requests are still in flight: old engine must stay alive.
        pool.reset();
        assertEquals(0, destroyed.size());

        // A new request immediately gets a brand-new engine with a fresh cookie jar.
        AndroidDbTransportPlugin.EngineSlot<String> req3 =
            pool.acquire(() -> "engine-" + created.incrementAndGet());
        assertEquals("engine-2", req3.engine);

        // Releasing only one of the old requests keeps the retired engine alive.
        pool.release(req1);
        assertEquals(0, destroyed.size());

        // Releasing the final old request shuts down the retired engine exactly once.
        pool.release(req2);
        pool.release(req2);
        assertEquals(List.of("engine-1"), destroyed);

        pool.release(req3);
        assertEquals(List.of("engine-1"), destroyed);
    }
}
