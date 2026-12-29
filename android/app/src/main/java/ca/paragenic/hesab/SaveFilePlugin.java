package ca.paragenic.hesab;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Saves a text file (backup, CSV) where the person chooses, in Android's own save screen: this phone, Google Drive...
 * The app's web view can't download files by itself. No permission is needed.
 */
@CapacitorPlugin(name = "SaveFile")
public class SaveFilePlugin extends Plugin {

    @PluginMethod
    public void save(PluginCall call) {
        if (call.getString("text") == null) {
            call.reject("Nothing to save");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("mime", "application/octet-stream"))
            .putExtra(Intent.EXTRA_TITLE, call.getString("name", "hesab"));
        try {
            startActivityForResult(call, intent, "chosen");
        } catch (android.content.ActivityNotFoundException e) {
            call.reject("This phone has no screen for saving files", e);
        }
    }

    @ActivityCallback
    private void chosen(PluginCall call, ActivityResult result) {
        Intent data = result.getData();
        Uri uri = result.getResultCode() == Activity.RESULT_OK && data != null ? data.getData() : null;
        String text = call == null ? null : call.getString("text");
        // Google Drive can be slow, so the file is written away from the screen's own thread.
        getBridge().execute(() -> {
            if (uri == null) {
                if (call != null) call.resolve(new JSObject().put("saved", false));
                return;
            }
            try {
                if (text == null) throw new IOException("The app was restarted while the file was being saved");
                try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                    if (out == null) throw new IOException("The file can't be opened");
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                }
                call.resolve(new JSObject().put("saved", true));
            } catch (Exception e) {
                // Don't leave an empty or half-written file that looks like a backup.
                try {
                    DocumentsContract.deleteDocument(getContext().getContentResolver(), uri);
                } catch (Exception ignored) {}
                if (call != null) call.reject("The file was not saved", e);
            }
        });
    }
}
