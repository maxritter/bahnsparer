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
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * Runs DB offer requests through Chromium's Android network stack.
 *
 * Android's URLConnection handshake is rejected on the journey endpoints while
 * Chromium succeeds against the same API. The bridge is allowlisted to DB's API
 * hosts and keeps certificate and hostname verification inside Cronet.
 */
@CapacitorPlugin(name = "AndroidDbTransport")
public final class AndroidDbTransportPlugin extends Plugin {

    private static final Set<String> ALLOWED_HOSTS = new HashSet<>(Arrays.asList(
        "app.services-bahn.de",
        "int.bahn.de",
        "www.bahn.de"
    ));
    private static final int BUFFER_BYTES = 32 * 1024;
    private static final int MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

    private static final ExecutorService networkExecutor = Executors.newFixedThreadPool(4);
    private static CronetEngine engine;

    private static synchronized CronetEngine engine(Context context) {
        if (engine == null) {
            engine = new CronetEngine.Builder(context.getApplicationContext())
                .enableBrotli(true)
                .enableHttp2(true)
                .enableQuic(true)
                .build();
        }
        return engine;
    }

    static boolean isAllowedUrl(String rawUrl) {
        if (rawUrl == null) return false;
        try {
            URI url = new URI(rawUrl);
            if (!"https".equals(url.getScheme()) || url.getHost() == null) return false;
            String host = url.getHost().toLowerCase(Locale.ROOT);
            String path = url.getPath();
            return (
                "app.services-bahn.de".equals(host) && path.startsWith("/mob/angebote/")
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
        try {
            send(getContext(), call.getData(), call::resolve, error -> call.reject(error));
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
        }
    }

    static UrlRequest send(
        Context context, JSONObject data, Consumer<JSObject> success, Consumer<String> failure
    ) {
        String rawUrl = data.optString("url", null);
        if (!isAllowedUrl(rawUrl)) {
            throw new IllegalArgumentException("URL is outside the DB transport allowlist");
        }

        String method = data.optString("method", "GET").toUpperCase(Locale.ROOT);
        if (!"GET".equals(method) && !"POST".equals(method)) {
            throw new IllegalArgumentException("Unsupported DB request method");
        }

        DbRequestCallback callback = new DbRequestCallback(success, failure);
        UrlRequest.Builder request = engine(context).newUrlRequestBuilder(rawUrl, callback, networkExecutor)
            .setHttpMethod(method);

        JSONObject headerValues = data.optJSONObject("headers");
        if (headerValues != null) {
            Iterator<String> names = headerValues.keys();
            while (names.hasNext()) {
                String name = names.next();
                String value = headerValues.optString(name, null);
                if (value != null) request.addHeader(name, value);
            }
        }

        if ("POST".equals(method)) {
            byte[] body = data.optString("body", "").getBytes(StandardCharsets.UTF_8);
            request.setUploadDataProvider(UploadDataProviders.create(body), networkExecutor);
        }
        UrlRequest startedRequest = request.build();
        startedRequest.start();
        return startedRequest;
    }

    private static final class DbRequestCallback extends UrlRequest.Callback {
        private final Consumer<JSObject> success;
        private final Consumer<String> failure;
        private final ByteArrayOutputStream response = new ByteArrayOutputStream();
        private int status;

        DbRequestCallback(Consumer<JSObject> success, Consumer<String> failure) {
            this.success = success;
            this.failure = failure;
        }

        @Override
        public void onRedirectReceived(UrlRequest request, UrlResponseInfo info, String newLocationUrl) {
            request.cancel();
            failure.accept("Unexpected DB redirect");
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
                failure.accept("DB response is too large");
                return;
            }
            response.write(bytes, 0, bytes.length);
            buffer.clear();
            request.read(buffer);
        }

        @Override
        public void onSucceeded(UrlRequest request, UrlResponseInfo info) {
            JSObject result = new JSObject();
            result.put("status", status);
            result.put("body", new String(response.toByteArray(), StandardCharsets.UTF_8));
            success.accept(result);
        }

        @Override
        public void onFailed(UrlRequest request, UrlResponseInfo info, CronetException error) {
            failure.accept("DB request failed");
        }

        @Override
        public void onCanceled(UrlRequest request, UrlResponseInfo info) {
            // Redirect and size failures already resolve the plugin call.
        }
    }
}
