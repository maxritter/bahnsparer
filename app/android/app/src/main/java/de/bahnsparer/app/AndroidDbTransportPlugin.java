package de.bahnsparer.app;

import android.content.Context;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.chromium.net.CronetEngine;
import org.chromium.net.CronetException;
import org.chromium.net.UploadDataProviders;
import org.chromium.net.UrlRequest;
import org.chromium.net.UrlResponseInfo;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Runs DB offer and Vendo requests through Chromium's Android network stack.
 *
 * Android's URLConnection handshake is rejected on the journey and board
 * endpoints while Chromium succeeds against the same API. The bridge is
 * allowlisted to DB's API hosts and keeps certificate and hostname verification
 * inside Cronet.
 */
@CapacitorPlugin(name = "AndroidDbTransport")
public final class AndroidDbTransportPlugin extends Plugin {

    private static final int BUFFER_BYTES = 32 * 1024;
    private static final int MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
    private static final int MAX_SHUTDOWN_ATTEMPTS = 5;
    private static final long FOREGROUND_TIMEOUT_MS = 25_000L;

    private static final ExecutorService networkExecutor = Executors.newFixedThreadPool(4);
    private static final ScheduledExecutorService shutdownExecutor =
        Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "cronet-shutdown");
            thread.setDaemon(true);
            return thread;
        });
    private static final EnginePool<CronetEngine> enginePool = new EnginePool<>(
        retired -> shutdownExecutor.execute(() -> shutdownEngine(retired, 0))
    );

    static final class EngineSlot<E> {
        final E engine;
        int inFlight;
        boolean retired;
        boolean shutDown;

        EngineSlot(E engine) {
            this.engine = engine;
        }
    }

    static final class EnginePool<E> {
        private final Consumer<E> destroyer;
        private EngineSlot<E> active;

        EnginePool(Consumer<E> destroyer) {
            this.destroyer = destroyer;
        }

        synchronized EngineSlot<E> acquire(Supplier<E> factory) {
            if (active == null) {
                active = new EngineSlot<>(factory.get());
            }
            active.inFlight++;
            return active;
        }

        void release(EngineSlot<E> slot) {
            boolean shouldDestroy = false;
            synchronized (this) {
                if (slot.inFlight > 0) {
                    slot.inFlight--;
                }
                if (slot.retired && slot.inFlight == 0 && !slot.shutDown) {
                    slot.shutDown = true;
                    shouldDestroy = true;
                }
            }
            if (shouldDestroy) {
                destroyer.accept(slot.engine);
            }
        }

        void reset() {
            EngineSlot<E> retired = null;
            boolean shouldDestroy = false;
            synchronized (this) {
                if (active != null) {
                    retired = active;
                    active = null;
                    retired.retired = true;
                    if (retired.inFlight == 0 && !retired.shutDown) {
                        retired.shutDown = true;
                        shouldDestroy = true;
                    }
                }
            }
            if (shouldDestroy) {
                destroyer.accept(retired.engine);
            }
        }
    }

    private static CronetEngine buildEngine(Context context) {
        return new CronetEngine.Builder(context.getApplicationContext())
            .enableBrotli(true)
            .enableHttp2(true)
            .enableQuic(true)
            .build();
    }

    private static void shutdownEngine(CronetEngine retiredEngine, int attempt) {
        try {
            retiredEngine.shutdown();
        } catch (IllegalStateException busy) {
            // Cronet may still be finishing its callback epilogue on the
            // executor right after a terminal callback ran.
            if (attempt < MAX_SHUTDOWN_ATTEMPTS) {
                shutdownExecutor.schedule(
                    () -> shutdownEngine(retiredEngine, attempt + 1),
                    50L << attempt,
                    TimeUnit.MILLISECONDS
                );
            }
        } catch (RuntimeException ignored) {
            // Already shut down or torn down with the process.
        }
    }

    private static boolean hasParentSegment(String rawPath) {
        String normalized = rawPath.toLowerCase(Locale.ROOT)
            .replace("%2e", ".")
            .replace("%2f", "/");
        for (String segment : normalized.split("/")) {
            if ("..".equals(segment)) return true;
        }
        return false;
    }

    private static String optNullableString(JSONObject object, String key) {
        return object.isNull(key) ? null : object.optString(key, null);
    }

    static boolean isAllowedUrl(String rawUrl) {
        if (rawUrl == null) return false;
        try {
            URI url = new URI(rawUrl);
            if (!"https".equals(url.getScheme()) || url.getHost() == null) return false;
            if (url.getPort() != -1 || url.getUserInfo() != null) return false;
            String rawPath = url.getRawPath();
            if (rawPath == null || hasParentSegment(rawPath)) return false;
            String host = url.getHost().toLowerCase(Locale.ROOT);
            String path = url.normalize().getPath();
            if (path == null) return false;
            return (
                "app.services-bahn.de".equals(host) && path.startsWith("/mob/")
            ) || (
                ("int.bahn.de".equals(host) || "www.bahn.de".equals(host)) &&
                path.startsWith("/web/api/angebote/")
            );
        } catch (URISyntaxException error) {
            return false;
        }
    }

    @PluginMethod
    public void request(PluginCall call) {
        AtomicBoolean settled = new AtomicBoolean(false);
        AtomicReference<ScheduledFuture<?>> watchdog = new AtomicReference<>();
        Consumer<JSObject> resolveOnce = result -> {
            ScheduledFuture<?> task = watchdog.getAndSet(null);
            if (task != null) task.cancel(false);
            if (settled.compareAndSet(false, true)) {
                call.resolve(result);
            }
        };
        Consumer<String> rejectOnce = error -> {
            ScheduledFuture<?> task = watchdog.getAndSet(null);
            if (task != null) task.cancel(false);
            if (settled.compareAndSet(false, true)) {
                call.reject(error);
            }
        };
        try {
            UrlRequest startedRequest = send(getContext(), call.getData(), resolveOnce, rejectOnce);
            // Bound foreground requests natively so a stalled transfer cannot
            // outlive the JS deadline and pin a retired CronetEngine forever.
            ScheduledFuture<?> task = shutdownExecutor.schedule(() -> {
                if (settled.compareAndSet(false, true)) {
                    startedRequest.cancel();
                    call.reject("DB request timed out");
                }
            }, FOREGROUND_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            watchdog.set(task);
            if (settled.get()) {
                ScheduledFuture<?> pending = watchdog.getAndSet(null);
                if (pending != null) pending.cancel(false);
            }
        } catch (IllegalArgumentException error) {
            rejectOnce.accept(error.getMessage());
        }
    }

    /**
     * Retires the active CronetEngine so the next request builds a fresh engine
     * with an empty in-memory CookieMonster, while in-flight requests drain
     * safely before the retired engine shuts down.
     */
    @PluginMethod
    public void resetSession(PluginCall call) {
        resetSession();
        call.resolve();
    }

    static void resetSession() {
        enginePool.reset();
    }

    static UrlRequest send(
        Context context, JSONObject data, Consumer<JSObject> success, Consumer<String> failure
    ) {
        String rawUrl = optNullableString(data, "url");
        if (!isAllowedUrl(rawUrl)) {
            throw new IllegalArgumentException("URL is outside the DB transport allowlist");
        }

        String methodRaw = optNullableString(data, "method");
        String method = (methodRaw == null ? "GET" : methodRaw).toUpperCase(Locale.ROOT);
        if (!"GET".equals(method) && !"POST".equals(method)) {
            throw new IllegalArgumentException("Unsupported DB request method");
        }

        EngineSlot<CronetEngine> slot = enginePool.acquire(() -> buildEngine(context));
        AtomicBoolean released = new AtomicBoolean(false);
        Runnable releaseOnce = () -> {
            if (released.compareAndSet(false, true)) {
                enginePool.release(slot);
            }
        };

        try {
            DbRequestCallback callback = new DbRequestCallback(success, failure, releaseOnce);
            UrlRequest.Builder request = slot.engine.newUrlRequestBuilder(rawUrl, callback, networkExecutor)
                .setHttpMethod(method);

            JSONObject headerValues = data.optJSONObject("headers");
            if (headerValues != null) {
                Iterator<String> names = headerValues.keys();
                while (names.hasNext()) {
                    String name = names.next();
                    String value = optNullableString(headerValues, name);
                    if (value != null) request.addHeader(name, value);
                }
            }

            if ("POST".equals(method)) {
                String bodyText = optNullableString(data, "body");
                byte[] body = (bodyText == null ? "" : bodyText).getBytes(StandardCharsets.UTF_8);
                request.setUploadDataProvider(UploadDataProviders.create(body), networkExecutor);
            }
            UrlRequest startedRequest = request.build();
            startedRequest.start();
            return startedRequest;
        } catch (RuntimeException error) {
            releaseOnce.run();
            throw error;
        }
    }

    private static final class DbRequestCallback extends UrlRequest.Callback {
        private final Consumer<JSObject> success;
        private final Consumer<String> failure;
        private final Runnable onFinished;
        private final AtomicBoolean settled = new AtomicBoolean(false);
        private final ByteArrayOutputStream response = new ByteArrayOutputStream();
        private int status;

        DbRequestCallback(Consumer<JSObject> success, Consumer<String> failure, Runnable onFinished) {
            this.success = success;
            this.failure = failure;
            this.onFinished = onFinished;
        }

        private void resolve(JSObject result) {
            if (settled.compareAndSet(false, true)) {
                success.accept(result);
            }
        }

        private void reject(String message) {
            if (settled.compareAndSet(false, true)) {
                failure.accept(message);
            }
        }

        @Override
        public void onRedirectReceived(UrlRequest request, UrlResponseInfo info, String newLocationUrl) {
            request.cancel();
            reject("Unexpected DB redirect");
        }

        @Override
        public void onResponseStarted(UrlRequest request, UrlResponseInfo info) {
            status = info.getHttpStatusCode();
            request.read(ByteBuffer.allocateDirect(BUFFER_BYTES));
        }

        @Override
        public void onReadCompleted(UrlRequest request, UrlResponseInfo info, ByteBuffer buffer) {
            buffer.flip();
            byte[] bytes = new byte[buffer.remaining()];
            buffer.get(bytes);
            if (response.size() + bytes.length > MAX_RESPONSE_BYTES) {
                request.cancel();
                reject("DB response is too large");
                return;
            }
            response.write(bytes, 0, bytes.length);
            buffer.clear();
            request.read(buffer);
        }

        @Override
        public void onSucceeded(UrlRequest request, UrlResponseInfo info) {
            try {
                JSObject result = new JSObject();
                result.put("status", status);
                result.put("body", new String(response.toByteArray(), StandardCharsets.UTF_8));
                resolve(result);
            } finally {
                onFinished.run();
            }
        }

        @Override
        public void onFailed(UrlRequest request, UrlResponseInfo info, CronetException error) {
            try {
                reject("DB request failed");
            } finally {
                onFinished.run();
            }
        }

        @Override
        public void onCanceled(UrlRequest request, UrlResponseInfo info) {
            try {
                // Redirect and size failures already rejected the call; settle
                // any external cancellation before releasing the engine slot.
                reject("DB request canceled");
            } finally {
                onFinished.run();
            }
        }
    }
}
