package pl.mad3d.skaner;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebViewClient;
import java.util.HashMap;
import java.util.Map;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;

public class MainActivity extends Activity {
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private static final int REQ_FILE = 1001;
    private static final int REQ_CAM = 1002;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setAllowContentAccess(true);
        web.setWebViewClient(new WebViewClient() {
            // v5: assets serwowane pod bezpiecznym adresem https aplikacji.
            // Na file:// modul WASM AI importowany z Blob URL wywalal
            // "Failed to construct 'URL': Invalid URL" (blob: nie jest
            // poprawna baza dla new URL() w ort-wasm-simd-threaded.mjs).
            @Override public WebResourceResponse shouldInterceptRequest(
                    WebView view, WebResourceRequest request) {
                return serveAsset(request.getUrl());
            }
            @Override public WebResourceResponse shouldInterceptRequest(
                    WebView view, String url) {
                return serveAsset(Uri.parse(url));
            }
            private WebResourceResponse serveAsset(Uri uri) {
                if (uri == null || !"appassets.androidplatform.net".equals(uri.getHost()))
                    return null;
                String path = uri.getPath();
                if (path == null || !path.startsWith("/assets/")) return null;
                String name = path.substring("/assets/".length());
                if (name.isEmpty() || name.contains("..")) return null;
                try {
                    InputStream is = getAssets().open(name);
                    String mime = "application/octet-stream";
                    if (name.endsWith(".html")) mime = "text/html";
                    else if (name.endsWith(".js") || name.endsWith(".mjs"))
                        mime = "text/javascript";
                    else if (name.endsWith(".wasm")) mime = "application/wasm";
                    else if (name.endsWith(".css")) mime = "text/css";
                    else if (name.endsWith(".png")) mime = "image/png";
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Access-Control-Allow-Origin", "*");
                    headers.put("Cross-Origin-Opener-Policy", "same-origin");
                    headers.put("Cross-Origin-Embedder-Policy", "require-corp");
                    headers.put("Cross-Origin-Resource-Policy", "same-origin");
                    return new WebResourceResponse(mime, "utf-8", 200, "OK",
                            headers, is);
                } catch (Exception e) {
                    return null;
                }
            }
        });
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(final PermissionRequest req) {
                runOnUiThread(() -> req.grant(req.getResources()));
            }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb,
                    FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent i = params.createIntent();
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try { startActivityForResult(i, REQ_FILE); }
                catch (Exception e) { fileCallback = null; return false; }
                return true;
            }
        });
        if (Build.VERSION.SDK_INT >= 23 &&
            checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAM);
        }
        web.loadUrl("https://appassets.androidplatform.net/assets/index.html");
    }

    @Override protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_FILE && fileCallback != null) {
            Uri[] uris = null;
            if (res == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    uris = new Uri[n];
                    for (int k = 0; k < n; k++) uris[k] = data.getClipData().getItemAt(k).getUri();
                } else if (data.getData() != null) {
                    uris = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(uris);
            fileCallback = null;
        }
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    public class Bridge {
        @JavascriptInterface public String readAsset(String name) {
            // Model AI i WASM dla JS (offline, z assets APK), jako base64.
            if (name == null || name.contains("..") || name.contains("/")) return null;
            try (InputStream is = getAssets().open(name)) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[65536]; int n;
                while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
                return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
            } catch (Exception e) { return null; }
        }

        @JavascriptInterface public String saveFile(String name, String base64, String mime) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                String where;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
                    cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                    cv.put(MediaStore.Downloads.RELATIVE_PATH,
                           Environment.DIRECTORY_DOWNLOADS + "/Skaner3D");
                    Uri uri = getContentResolver().insert(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri == null) return "BŁĄD: nie udało się utworzyć pliku";
                    try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                        os.write(bytes);
                    }
                    where = "Pobrane/Skaner3D/" + name;
                } else {
                    File dir = new File(getExternalFilesDir(
                        Environment.DIRECTORY_DOWNLOADS), "Skaner3D");
                    dir.mkdirs();
                    File f = new File(dir, name);
                    try (FileOutputStream os = new FileOutputStream(f)) { os.write(bytes); }
                    where = f.getAbsolutePath();
                }
                final String msg = "Zapisano: " + where;
                runOnUiThread(() -> Toast.makeText(MainActivity.this, msg,
                    Toast.LENGTH_LONG).show());
                return msg;
            } catch (Exception e) {
                return "BŁĄD zapisu: " + e.getMessage();
            }
        }
    }
}
