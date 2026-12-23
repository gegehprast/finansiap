package app.finansiap;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * "Save to phone": opens Android's Save-as dialog (the Storage Access
 * Framework), so the user picks a folder, Downloads, Drive or an SD card, and
 * copies a file the app wrote to its cache there. Takes the cache file's URI
 * rather than its bytes, so a large backup isn't pushed through the bridge.
 */
@CapacitorPlugin(name = "FileSaver")
public class FileSaverPlugin extends Plugin {

    @PluginMethod
    public void save(PluginCall call) {
        String source = call.getString("source");
        String name = call.getString("name");
        if (source == null || name == null) {
            call.reject("source and name are required");
            return;
        }
        if (sourceFile(source) == null) {
            call.reject("Only files in the app's cache can be saved");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("mimeType", "application/octet-stream"));
        intent.putExtra(Intent.EXTRA_TITLE, name);
        startActivityForResult(call, intent, "onSaveResult");
    }

    @ActivityCallback
    private void onSaveResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        Uri target = data != null ? data.getData() : null;
        if (result.getResultCode() != Activity.RESULT_OK || target == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("saved", false);
            call.resolve(cancelled);
            return;
        }
        File source = sourceFile(call.getString("source"));
        // Copy off the main thread: a backup with photos can be tens of MB.
        new Thread(() -> {
            try (
                InputStream in = new FileInputStream(source);
                OutputStream out = getContext().getContentResolver().openOutputStream(target, "wt")
            ) {
                if (out == null) throw new IOException("Couldn't open the chosen location");
                byte[] buffer = new byte[64 * 1024];
                int n;
                while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
                JSObject saved = new JSObject();
                saved.put("saved", true);
                saved.put("name", displayName(target));
                call.resolve(saved);
            } catch (IOException | SecurityException e) {
                call.reject("Couldn't save the file", "SAVE_FAILED", e);
            }
        }).start();
    }

    /** The cache file behind a file:// URI, or null if it's anywhere else. */
    private File sourceFile(String uri) {
        if (uri == null) return null;
        String path = Uri.parse(uri).getPath();
        if (path == null) return null;
        try {
            File file = new File(path).getCanonicalFile();
            String cache = getContext().getCacheDir().getCanonicalPath() + File.separator;
            return file.getPath().startsWith(cache) && file.isFile() ? file : null;
        } catch (IOException e) {
            return null;
        }
    }

    /** The name the provider actually used (it may add " (1)" and the like). */
    private String displayName(Uri uri) {
        try (Cursor c = getContext().getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (RuntimeException ignored) {
            // Some providers don't answer queries; the name is only for the toast.
        }
        return null;
    }
}
