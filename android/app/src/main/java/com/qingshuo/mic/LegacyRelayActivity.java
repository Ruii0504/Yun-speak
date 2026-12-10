package com.qingshuo.mic;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Native permission and trusted-service host for the shared 轻说 phone web client. */
public class LegacyRelayActivity extends AppCompatActivity {
  private static final String PREFS = "qingshuo";
  private static final int MEDIA_PERMISSION = 42;
  private final ExecutorService network = Executors.newSingleThreadExecutor();
  private WebView web;
  private TextView connection;
  private LinearLayout welcome;
  private TextView welcomeMessage;
  private String service = "";
  private PermissionRequest pendingPermission;
  private boolean foreground;
  private boolean systemPermissionPending;
  private int configurationGeneration;

  @SuppressLint("SetJavaScriptEnabled")
  @Override public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    LinearLayout layout = new LinearLayout(this);
    layout.setOrientation(LinearLayout.VERTICAL);
    layout.setBackgroundColor(Color.rgb(244, 246, 251));
    LinearLayout bar = new LinearLayout(this);
    bar.setGravity(Gravity.CENTER_VERTICAL);
    int pad = (int) (12 * getResources().getDisplayMetrics().density);
    bar.setPadding(pad, pad / 2, pad, pad / 2);
    ImageView logo = new ImageView(this);
    logo.setImageResource(R.drawable.qingshuo_mark);
    bar.addView(logo, new LinearLayout.LayoutParams(pad * 3, pad * 3));
    connection = new TextView(this);
    connection.setText(R.string.configure_first);
    connection.setTextColor(Color.rgb(12, 23, 84));
    connection.setTextSize(12);
    connection.setPadding(pad, 0, pad / 2, 0);
    bar.addView(connection, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
    Button settings = new Button(this);
    settings.setText(R.string.server_title);
    settings.setOnClickListener(v -> askServer());
    bar.addView(settings);
    layout.addView(bar);
    welcome = new LinearLayout(this);
    welcome.setOrientation(LinearLayout.VERTICAL);
    welcome.setGravity(Gravity.CENTER);
    welcome.setPadding(pad * 2, pad * 2, pad * 2, pad * 2);
    ImageView welcomeLogo = new ImageView(this);
    welcomeLogo.setImageResource(R.drawable.qingshuo_mark);
    welcome.addView(welcomeLogo, new LinearLayout.LayoutParams(pad * 7, pad * 7));
    TextView welcomeTitle = new TextView(this);
    welcomeTitle.setText(R.string.welcome_title);
    welcomeTitle.setTextColor(Color.rgb(12, 23, 84));
    welcomeTitle.setTextSize(24);
    welcomeTitle.setGravity(Gravity.CENTER);
    welcome.addView(welcomeTitle);
    welcomeMessage = new TextView(this);
    welcomeMessage.setText(R.string.welcome_body);
    welcomeMessage.setTextColor(Color.rgb(81, 91, 118));
    welcomeMessage.setTextSize(15);
    welcomeMessage.setGravity(Gravity.CENTER);
    welcomeMessage.setPadding(0, pad * 2, 0, pad * 2);
    welcome.addView(welcomeMessage);
    Button configure = new Button(this);
    configure.setText(R.string.server_title);
    configure.setOnClickListener(v -> askServer());
    welcome.addView(configure);
    layout.addView(welcome, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
    web = new WebView(this);
    web.setVisibility(android.view.View.GONE);
    web.setBackgroundColor(Color.rgb(244, 246, 251));
    layout.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
    setContentView(layout);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    s.setMediaPlaybackRequiresUserGesture(true);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) s.setSafeBrowsingEnabled(true);
    web.setWebChromeClient(new WebChromeClient() {
      @Override public void onPermissionRequest(PermissionRequest request) {
        runOnUiThread(() -> requestMediaPermission(request));
      }
      @Override public void onPermissionRequestCanceled(PermissionRequest request) {
        runOnUiThread(() -> { if (pendingPermission == request) pendingPermission = null; });
      }
    });
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        if (isTrustedPage(request.getUrl().toString())) return false;
        Toast.makeText(LegacyRelayActivity.this, R.string.use_service_button, Toast.LENGTH_LONG).show();
        return true;
      }
      @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        if ("http".equalsIgnoreCase(request.getUrl().getScheme())) {
          return new WebResourceResponse("text/plain", "utf-8", 403, "HTTPS required", null,
              new ByteArrayInputStream(new byte[0]));
        }
        return null;
      }
      @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
        denyPendingPermission();
        if (!isTrustedPage(url)) { view.stopLoading(); connection.setText(R.string.use_service_button); }
      }
      @Override public void onPageFinished(WebView view, String url) {
        if (isTrustedPage(url)) connection.setText(Uri.parse(service).getHost());
      }
      @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame()) showWelcome(R.string.load_failed);
      }
      @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
        handler.cancel();
        showWelcome(R.string.ssl_failed);
      }
    });
    // A new product has no inherited official endpoint or implicit network request.
    String saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString("server", "");
    if (saved != null && !saved.isEmpty()) verifyService(saved, false, null);
    // With no configured server the local welcome screen makes the next action explicit.
  }

  private void showWelcome(int message) {
    cancelPageCapture(); denyPendingPermission();
    connection.setText(message);
    welcomeMessage.setText(getString(R.string.welcome_error, getString(message), getString(R.string.welcome_body)));
    welcome.setVisibility(android.view.View.VISIBLE);
    web.setVisibility(android.view.View.GONE);
  }

  private boolean sameOrigin(String left, String right) {
    try {
      URI a = new URI(left), b = new URI(right);
      int ap = a.getPort() == -1 ? 443 : a.getPort();
      int bp = b.getPort() == -1 ? 443 : b.getPort();
      return "https".equalsIgnoreCase(a.getScheme()) && "https".equalsIgnoreCase(b.getScheme())
          && a.getHost() != null && a.getHost().equalsIgnoreCase(b.getHost()) && ap == bp
          && a.getRawUserInfo() == null && b.getRawUserInfo() == null;
    } catch (Exception e) { return false; }
  }

  private boolean isTrustedPage(String url) {
    if (service.isEmpty() || !sameOrigin(service, url)) return false;
    String base = Uri.parse(service).getPath();
    if (base == null) base = "";
    String p = Uri.parse(url).getPath();
    return (base + "/app").equals(p) || (p != null && p.matches(java.util.regex.Pattern.quote(base + "/m/") + "(?:[0-9a-f]{12}|[0-9a-f]{32})"));
  }

  private String normalizeService(String text) throws Exception {
    String value = text.trim().replaceAll("/+$", "");
    if (!value.contains("://")) value = "https://" + value;
    URI u = new URI(value).normalize();
    if (!"https".equalsIgnoreCase(u.getScheme()) || u.getHost() == null || u.getRawUserInfo() != null
        || u.getRawQuery() != null || u.getRawFragment() != null || u.getPort() == 0 || u.getPort() > 65535
        || u.getRawPath().contains("%") || u.getRawPath().contains("\\")) throw new Exception("invalid");
    String p = u.getRawPath().replaceAll("/+$", "").replaceAll("/app$", "");
    return new URI("https", null, u.getHost().toLowerCase(java.util.Locale.ROOT), u.getPort(), p, null, null).toASCIIString().replaceAll("/+$", "");
  }

  private void askServer() {
    EditText input = new EditText(this);
    input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    input.setSingleLine(true);
    input.setHint(R.string.server_placeholder);
    input.setText(service.isEmpty() ? getSharedPreferences(PREFS, MODE_PRIVATE).getString("server", "") : service);
    AlertDialog dialog = new AlertDialog.Builder(this).setTitle(R.string.server_title)
        .setMessage(R.string.server_hint).setView(input)
        .setPositiveButton(R.string.check_connect, null).setNegativeButton(android.R.string.cancel, (d, w) -> configurationGeneration++).create();
    dialog.setOnCancelListener(d -> configurationGeneration++);
    dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
      try {
        String next = normalizeService(input.getText().toString());
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
        verifyService(next, true, dialog);
      } catch (Exception e) { input.setError(getString(R.string.bad_server)); }
    }));
    dialog.show();
  }

  private void verifyService(String candidate, boolean save, AlertDialog dialog) {
    final int generation = ++configurationGeneration;
    connection.setText(R.string.checking_service);
    network.execute(() -> {
      boolean valid = false;
      HttpURLConnection http = null;
      try {
        String normalized = normalizeService(candidate);
        http = (HttpURLConnection) new java.net.URL(normalized + "/health").openConnection();
        http.setConnectTimeout(6000); http.setReadTimeout(6000); http.setInstanceFollowRedirects(false);
        http.setRequestProperty("Accept", "application/json");
        if (http.getResponseCode() != 200) throw new Exception("health");
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        try (InputStream in = http.getInputStream()) {
          byte[] buffer = new byte[1024]; int count;
          while ((count = in.read(buffer)) != -1) {
            if (body.size() + count > 4096) throw new Exception("health too large");
            body.write(buffer, 0, count);
          }
        }
        JSONObject health = new JSONObject(new String(body.toByteArray(), StandardCharsets.UTF_8));
        valid = "qingshuo-relay".equals(health.optString("service")) && health.optInt("protocol") == 2;
      } catch (Exception ignored) { /* Report a product-level HTTPS / health failure below. */ }
      finally { if (http != null) http.disconnect(); }
      final boolean ok = valid;
      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed() || generation != configurationGeneration) return;
        if (dialog != null && dialog.isShowing()) dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
        if (!ok) {
          connection.setText(R.string.health_failed);
          Toast.makeText(this, R.string.health_failed, Toast.LENGTH_LONG).show();
          return;
        }
        cancelPageCapture(); denyPendingPermission();
        service = candidate;
        if (save) getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("server", service).apply();
        if (dialog != null) dialog.dismiss();
        connection.setText(Uri.parse(service).getHost());
        welcome.setVisibility(android.view.View.GONE);
        web.setVisibility(android.view.View.VISIBLE);
        web.loadUrl(service + "/app");
      });
    });
  }

  private String androidPermission(String resource) {
    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
    return null;
  }

  private void requestMediaPermission(PermissionRequest request) {
    if (!foreground || systemPermissionPending || !sameOrigin(service, request.getOrigin().toString())
        || !isTrustedPage(web.getUrl())) { request.deny(); return; }
    List<String> missing = new ArrayList<>();
    for (String resource : request.getResources()) {
      String permission = androidPermission(resource);
      // Only microphone and QR camera resources are allowed, never blanket grant getResources().
      if (permission == null) { request.deny(); return; }
      if (ContextCompat.checkSelfPermission(this, permission) != PackageManager.PERMISSION_GRANTED) missing.add(permission);
    }
    denyPendingPermission();
    pendingPermission = request;
    if (missing.isEmpty()) grantPendingPermission();
    else {
      systemPermissionPending = true;
      ActivityCompat.requestPermissions(this, missing.toArray(new String[0]), MEDIA_PERMISSION);
    }
  }

  private void denyPendingPermission() {
    PermissionRequest request = pendingPermission; pendingPermission = null;
    if (request != null) request.deny();
  }

  private void grantPendingPermission() {
    PermissionRequest request = pendingPermission; pendingPermission = null;
    if (request == null) return;
    if (!foreground || !isTrustedPage(web.getUrl()) || !sameOrigin(service, request.getOrigin().toString())) { request.deny(); return; }
    List<String> allowed = new ArrayList<>();
    for (String resource : request.getResources()) {
      String permission = androidPermission(resource);
      if (permission == null || ContextCompat.checkSelfPermission(this, permission) != PackageManager.PERMISSION_GRANTED) { request.deny(); return; }
      allowed.add(resource);
    }
    request.grant(allowed.toArray(new String[0]));
  }

  @Override public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] results) {
    super.onRequestPermissionsResult(requestCode, permissions, results);
    if (requestCode == MEDIA_PERMISSION) { systemPermissionPending = false; grantPendingPermission(); }
  }
  private void cancelPageCapture() {
    if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('qingshuo-pause'));", null);
  }
  @Override protected void onResume() { super.onResume(); foreground = true; if (web != null) web.onResume(); }
  @Override protected void onPause() { foreground = false; cancelPageCapture(); denyPendingPermission(); if (web != null) web.onPause(); super.onPause(); }
  @Override public void onBackPressed() {
    cancelPageCapture();
    if (web.canGoBack() && isTrustedPage(web.getUrl())) web.goBack(); else super.onBackPressed();
  }
  @Override protected void onDestroy() {
    configurationGeneration++; denyPendingPermission(); network.shutdownNow();
    if (web != null) {
      web.stopLoading(); web.setWebChromeClient(null); web.setWebViewClient(new WebViewClient());
      if (web.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) web.getParent()).removeView(web);
      web.destroy(); web = null;
    }
    super.onDestroy();
  }
}
