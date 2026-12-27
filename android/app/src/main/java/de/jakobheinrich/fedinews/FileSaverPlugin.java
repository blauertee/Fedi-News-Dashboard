package de.jakobheinrich.fedinews;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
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
 * Writes a text to a file the user names in the system's "Save as ..." window. The app gets
 * access to that one file and needs no permission. Called by platform/files/FileTransfer.ts:
 * a WebView can't hand out a download.
 */
@CapacitorPlugin(name = "FileSaver")
public class FileSaverPlugin extends Plugin {

    /** Resolves with {saved: false} if the user closes the window, rejects if the file can't be written. */
    @PluginMethod
    public void save(PluginCall call) {
        if (call.getString("name") == null || call.getString("text") == null) {
            call.reject("a name and a text are needed");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("mimeType", "application/octet-stream"))
            .putExtra(Intent.EXTRA_TITLE, call.getString("name"));
        try {
            startActivityForResult(call, intent, "write");
        } catch (ActivityNotFoundException e) {
            call.reject("this device has no window to choose a file", e);
        }
    }

    @ActivityCallback
    private void write(PluginCall call, ActivityResult result) {
        if (call == null) return; // the app was ended meanwhile
        Uri file = result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
        if (file != null) {
            // "wt": what an existing file of that name held is gone, not only overwritten at its start.
            try (OutputStream out = getContext().getContentResolver().openOutputStream(file, "wt")) {
                if (out == null) throw new IOException("the file can't be opened");
                out.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            } catch (IOException | SecurityException e) {
                call.reject("the file couldn't be written", e);
                return;
            }
        }
        JSObject answer = new JSObject();
        answer.put("saved", file != null);
        call.resolve(answer);
    }
}
