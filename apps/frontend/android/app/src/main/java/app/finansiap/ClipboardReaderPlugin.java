package app.finansiap;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Reads the clipboard for the paste button. The WebView refuses
 * navigator.clipboard.read(), and the stock Capacitor clipboard plugin only
 * returns text, so a copied image (a content:// URI) would arrive as its URI.
 * This returns images as base64 bytes and everything else as text.
 */
@CapacitorPlugin(name = "ClipboardReader")
public class ClipboardReaderPlugin extends Plugin {

    /** Same cap as the engine's upload limit, so nothing huge crosses the bridge. */
    private static final int MAX_IMAGE_BYTES = 15 * 1024 * 1024;

    @PluginMethod
    public void read(PluginCall call) {
        ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        JSObject result = new JSObject();
        JSArray images = new JSArray();
        StringBuilder text = new StringBuilder();

        ClipData clip = clipboard != null && clipboard.hasPrimaryClip() ? clipboard.getPrimaryClip() : null;
        if (clip != null) {
            ContentResolver resolver = getContext().getContentResolver();
            for (int i = 0; i < clip.getItemCount(); i++) {
                ClipData.Item item = clip.getItemAt(i);
                Uri uri = item.getUri();
                String type = uri != null ? resolver.getType(uri) : null;
                if (type != null && type.startsWith("image/")) {
                    try {
                        byte[] bytes = readAll(resolver, uri);
                        if (bytes == null) {
                            call.reject("The copied image is too large", "TOO_LARGE");
                            return;
                        }
                        JSObject image = new JSObject();
                        image.put("mimeType", type);
                        image.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
                        images.put(image);
                    } catch (IOException | SecurityException e) {
                        call.reject("Couldn't open the copied image", "UNREADABLE", e);
                        return;
                    }
                } else if (item.getText() != null) {
                    text.append(item.getText());
                } else if (uri == null) {
                    CharSequence coerced = item.coerceToText(getContext());
                    if (coerced != null) text.append(coerced);
                }
            }
        }

        result.put("text", text.toString());
        result.put("images", images);
        call.resolve(result);
    }

    /** Reads the whole stream, or returns null past MAX_IMAGE_BYTES. */
    private static byte[] readAll(ContentResolver resolver, Uri uri) throws IOException {
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) throw new IOException("No stream for " + uri);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[64 * 1024];
            int total = 0;
            int n;
            while ((n = in.read(buffer)) != -1) {
                total += n;
                if (total > MAX_IMAGE_BYTES) return null;
                out.write(buffer, 0, n);
            }
            return out.toByteArray();
        }
    }
}
