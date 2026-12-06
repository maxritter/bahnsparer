package de.bahnsparer.app;

import android.app.Application;

import com.getcapacitor.JSObject;

import io.ionic.backgroundrunner.plugin.OfferTransport;
import org.chromium.net.UrlRequest;
import org.json.JSONObject;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

public final class BahnsparerApplication extends Application implements OfferTransport {
    @Override
    public JSONObject requestOffer(JSONObject data) {
        CompletableFuture<JSObject> result = new CompletableFuture<>();
        try {
            UrlRequest request = AndroidDbTransportPlugin.send(this, data, result::complete, error ->
                result.completeExceptionally(new IllegalStateException(error))
            );
            return awaitOffer(result, request);
        } catch (IllegalArgumentException error) {
            return failure(error.getMessage());
        }
    }

    private static JSONObject awaitOffer(CompletableFuture<JSObject> result, UrlRequest request) {
        try {
            // QuickJS calls its own Android fetch synchronously too. Bound the
            // native call so it can always hand control back to the runner.
            return result.get(15, TimeUnit.SECONDS);
        } catch (TimeoutException error) {
            request.cancel();
            return failure("DB request timed out");
        } catch (InterruptedException error) {
            request.cancel();
            Thread.currentThread().interrupt();
            return failure("DB request interrupted");
        } catch (ExecutionException error) {
            return failure(error.getCause().getMessage());
        }
    }

    private static JSObject failure(String message) {
        JSObject result = new JSObject();
        result.put("error", message);
        return result;
    }
}
