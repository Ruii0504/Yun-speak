package com.qingshuo.mic;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.journeyapps.barcodescanner.ScanContract;
import com.journeyapps.barcodescanner.ScanOptions;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** LAN-only production entry. The former relay implementation remains in LegacyRelayActivity. */
public class MainActivity extends AppCompatActivity {
  static final String LOCAL_ORIGIN = LocalPhonePage.ORIGIN;
  static final String LOCAL_PAGE = LocalPhonePage.URL;
  private static final String PREFS = "qingshuo-lan";
  private static final int AUDIO_PERMISSION = 42;
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private LinearLayout layout;
  private ScrollView home;
  private TextView state, savedComputer;
  private EditText fullLink;
  private Button reconnect;
  private WebView web;
  private LocalPhonePage localPage;
  private final android.os.Handler pageUi = new android.os.Handler(android.os.Looper.getMainLooper());
  private Runnable pageTimeout;
  private LanPairing paired;
  private PinnedLanClient client;
  private LanWebSocketBridge bridge;
  private ConnectivityManager networks;
  private String permissionConnect;
  private boolean microphonePermissionPending;
  private final java.util.concurrent.atomic.AtomicReference<PinnedLanClient> inFlight = new java.util.concurrent.atomic.AtomicReference<>();
  private volatile int generation;
  private boolean foreground, loading, pageTrusted, registered, destroyed;
  private String scanned;

  private final ActivityResultLauncher<ScanOptions> scanner = registerForActivityResult(new ScanContract(), result -> {
    if (result.getContents() == null) { state.setText("扫码已取消，可重新扫码或填写完整链接。"); return; }
    scanned = result.getContents();
    fullLink.setText(scanned);
    connectScanned();
  });
  private final ConnectivityManager.NetworkCallback networkCallback = new ConnectivityManager.NetworkCallback() {
    @Override public void onLost(@NonNull Network network) {
      runOnUiThread(() -> { if (client != null && network.equals(client.network)) stopSession("局域网已断开，请恢复同一 Wi-Fi 后重试连接。"); });
    }
    @Override public void onLinkPropertiesChanged(@NonNull Network network, @NonNull LinkProperties properties) {
      runOnUiThread(() -> {
        if (client != null && network.equals(client.network) && !PinnedLanClient.matches(networks, network, client.pairing))
          stopSession("局域网地址已变化，请检查同一 Wi-Fi 后重试连接。");
      });
    }
  };

  @Override public void onCreate(Bundle stateBundle) {
    super.onCreate(stateBundle);
    networks = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
    buildHome();
    try {
      String saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString("computer", "");
      if (saved != null && !saved.isEmpty()) paired = LanPairing.parse(saved);
    } catch (IllegalArgumentException ignored) { getSharedPreferences(PREFS, MODE_PRIVATE).edit().clear().apply(); }
    updateSaved();
    try {
      NetworkRequest request = new NetworkRequest.Builder()
          .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
          .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
          .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET).build();
      networks.registerNetworkCallback(request, networkCallback); registered = true;
    } catch (RuntimeException ignored) { state.setText("网络状态监听不可用，连接时仍会检查实际网段。"); }
  }
  private Button button(String text, LinearLayout parent, View.OnClickListener action) {
    Button button = new Button(this); button.setText(text); button.setAllCaps(false);
    button.setOnClickListener(action); parent.addView(button); return button;
  }
  private void buildHome() {
    int pad = (int) (16 * getResources().getDisplayMetrics().density);
    layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL);
    layout.setBackgroundColor(Color.rgb(244, 246, 251));
    LinearLayout bar = new LinearLayout(this); bar.setGravity(Gravity.CENTER_VERTICAL);
    bar.setPadding(pad, pad / 2, pad, pad / 2);
    ImageView logo = new ImageView(this); logo.setImageResource(R.drawable.qingshuo_mark);
    bar.addView(logo, new LinearLayout.LayoutParams(pad * 2, pad * 2));
    TextView title = new TextView(this); title.setText("轻说 · 局域网麦克风"); title.setTextColor(Color.rgb(12, 23, 84)); title.setTextSize(17);
    title.setPadding(pad / 2, 0, 0, 0); bar.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
    button("换电脑", bar, v -> changeComputer()); layout.addView(bar);
    state = new TextView(this); state.setText("请在电脑开启「手机当麦克风」，两端连接同一局域网。");
    state.setTextColor(Color.rgb(12, 23, 84)); state.setPadding(pad, pad / 2, pad, pad / 2); layout.addView(state);
    home = new ScrollView(this);
    LinearLayout body = new LinearLayout(this); body.setOrientation(LinearLayout.VERTICAL); body.setPadding(pad, pad, pad, pad);
    TextView heading = new TextView(this); heading.setText("手机说话，电脑落字"); heading.setTextSize(25); heading.setTextColor(Color.rgb(12, 23, 84)); body.addView(heading);
    TextView help = new TextView(this); help.setText("扫描电脑上的局域网配对二维码，或粘贴完整配对链接。\n点击开始录音，再次点击结束并提交；识别与文字输出在电脑完成。"); help.setTextSize(16); help.setPadding(0, pad, 0, pad); body.addView(help);
    button("扫码配对电脑", body, v -> {
      stopSession("将镜头对准电脑上的配对二维码。");
      scanner.launch(new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("扫描轻说电脑端的局域网配对二维码")
          .setBeepEnabled(false).setOrientationLocked(true));
    });
    fullLink = new EditText(this); fullLink.setHint("完整链接：https://192.168…:端口/?t=…#fp=…");
    fullLink.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
    fullLink.setMaxLines(4); fullLink.setTextSize(14);
    if (android.os.Build.VERSION.SDK_INT >= 26) fullLink.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
    fullLink.setContentDescription("完整局域网配对链接，包含配对令牌和证书指纹"); body.addView(fullLink);
    button("使用完整链接配对", body, v -> connect(fullLink.getText().toString().trim()));
    savedComputer = new TextView(this); savedComputer.setPadding(0, pad, 0, pad / 2); body.addView(savedComputer);
    reconnect = button("重试连接已配对电脑", body, v -> { if (paired != null) connect(paired.savedUrl()); });
    TextView privacy = new TextView(this); privacy.setText("配对仅保存在本机。录音中切到后台或失去焦点会取消录音并断开连接；已提交的录音仍可能在电脑上完成处理。回来后请点击重试连接。\n内测版本 0.18.2-lan（12）"); privacy.setPadding(0, pad, 0, 0); body.addView(privacy);
    home.addView(body); layout.addView(home, new LinearLayout.LayoutParams(-1, 0, 1)); setContentView(layout);
  }
  private void updateSaved() {
    savedComputer.setText(paired == null ? "尚未配对电脑" : "已记住电脑：" + paired.host + ":" + paired.port);
    reconnect.setVisibility(paired == null ? View.GONE : View.VISIBLE);
  }
  private void changeComputer() {
    stopSession("重新扫码或粘贴另一台电脑的完整配对链接。");
    if (paired == null) return;
    new AlertDialog.Builder(this).setTitle("换电脑").setMessage("重新扫码会在验证成功后替换已记住的电脑，也可立即清除配对。")
        .setPositiveButton("重新扫码", (d, which) -> scanner.launch(new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("扫描新电脑的配对二维码").setBeepEnabled(false)))
        .setNeutralButton("清除配对", (d, which) -> {
          paired = null; fullLink.setText(""); getSharedPreferences(PREFS, MODE_PRIVATE).edit().clear().apply(); updateSaved(); state.setText("已清除配对，请扫码或粘贴完整链接。");
        }).setNegativeButton("取消", null).show();
  }
  private void connectScanned() {
    if (scanned != null && foreground && hasWindowFocus()) {
      String value = scanned; scanned = null; connect(value);
    }
  }
  private void connect(String value) {
    stopSession("正在验证电脑身份并连接…");
    final LanPairing candidate;
    final Network network;
    try {
      candidate = LanPairing.parse(value);
      network = PinnedLanClient.findNetwork(networks, candidate);
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) throw new IllegalArgumentException("当前 Android 系统 WebView 不支持安全传输桥，请更新系统 WebView 后重试。");
    } catch (Exception e) { state.setText(e.getMessage()); return; }
    if (!foreground || !hasWindowFocus()) { state.setText("请回到应用后重试连接。"); return; }
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      permissionConnect = candidate.savedUrl();
      if (!microphonePermissionPending) {
        microphonePermissionPending = true;
        state.setText("请允许麦克风权限，授权后连接电脑。授权不会开始录音，连接后点击开始录音，再次点击结束并提交。");
        ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.RECORD_AUDIO}, AUDIO_PERMISSION);
      }
      return;
    }
    permissionConnect = null;
    loading = true; int attempt = generation;
    worker.execute(() -> {
      PinnedLanClient pending = null;
      try {
        pending = new PinnedLanClient(candidate, network);
        if (attempt != generation) { pending.dispose(); return; }
        final PinnedLanClient ready = pending;
        inFlight.set(ready);
        if (attempt != generation) { inFlight.compareAndSet(ready, null); ready.dispose(); return; }
        String html = ready.fetchPage();
        String adapter;
        try (InputStream in = getAssets().open("lan/transport.js")) {
          ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buf = new byte[4096]; int n;
          while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
          adapter = new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
        final String bridgeScript = adapter;
        runOnUiThread(() -> {
          if (destroyed || attempt != generation || !foreground || !hasWindowFocus()
              || !PinnedLanClient.matches(networks, network, candidate)) { ready.dispose(); return; }
          inFlight.compareAndSet(ready, null);
          loading = false; paired = candidate; client = ready;
          getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("computer", candidate.savedUrl()).apply();
          fullLink.setText(""); updateSaved();
          try { loadPhone(html, bridgeScript); }
          catch (RuntimeException failure) { stopSession("手机页面初始化失败，请更新 Android 系统 WebView 后重试。"); }
        });
      } catch (Exception e) {
        if (pending != null) { inFlight.compareAndSet(pending, null); pending.dispose(); }
        runOnUiThread(() -> {
          if (destroyed || attempt != generation) return;
          loading = false;
          state.setText(e instanceof IllegalArgumentException ? e.getMessage()
              : "连接校验失败：确认同一 Wi-Fi、电脑在线及设备时间。证书变化需重新扫码，应用不会忽略证书错误。");
        });
      }
    });
  }
  private String currentWebViewVersion() {
    try {
      PackageInfo provider = WebViewCompat.getCurrentWebViewPackage(this);
      return provider == null ? null : provider.versionName;
    } catch (RuntimeException unavailable) {
      return null; // Missing provider metadata must not block a working LAN session.
    }
  }
  @SuppressLint("SetJavaScriptEnabled")
  private void loadPhone(String html, String adapter) {
    String epoch = UUID.randomUUID().toString();
    bridge = new LanWebSocketBridge(client, epoch, text -> state.setText(text));
    WebView phone = new WebView(this); web = phone;
    WebSettings settings = phone.getSettings(); settings.setJavaScriptEnabled(true); settings.setDomStorageEnabled(false);
    settings.setAllowFileAccess(false); settings.setAllowContentAccess(false);
    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW); settings.setMediaPlaybackRequiresUserGesture(true);
    if (android.os.Build.VERSION.SDK_INT >= 26) settings.setSafeBrowsingEnabled(true);
    phone.setBackgroundColor(Color.rgb(244, 246, 251));
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) throw new IllegalStateException("Secure bridge unavailable");
    WebViewCompat.addWebMessageListener(phone, "QingshuoNative", Collections.singleton(LOCAL_ORIGIN), (view, message, source, mainFrame, reply) -> {
      if (client != null && !PinnedLanClient.matches(networks, client.network, client.pairing)) { stopSession("局域网已变化，请重试连接。"); return; }
      if (view == web && pageTrusted && foreground && hasWindowFocus() && mainFrame && localOrigin(source) && trustedUrl(view.getUrl()) && bridge != null)
        bridge.handle(message.getData(), reply);
    });
    phone.setWebChromeClient(new WebChromeClient() {
      @Override public void onPermissionRequest(PermissionRequest request) { requestAudio(request); }

    });
    // loadPhone runs only after the pinned LAN page fetch and current-network checks succeed.
    localPage = new LocalPhonePage(html, adapter, org.json.JSONObject.quote(epoch), org.json.JSONObject.quote(paired.origin),
        Build.MODEL, Build.VERSION.RELEASE, currentWebViewVersion());
    layout.addView(phone, new LinearLayout.LayoutParams(-1, 0, 1)); home.setVisibility(View.GONE);
    phone.setWebViewClient(new LocalPhoneWebViewClient(localPage, new LocalPhoneWebViewClient.Events() {
      @Override public void loaded(WebView view) {
        if (view != web) return;
        clearPageTimeout();
        if ("电脑身份已验证，正在加载手机页面…".contentEquals(state.getText()))
          state.setText("手机页面已加载，正在连接已配对电脑…");
      }
      @Override public void failed(WebView view, String detail) {
        if (view == web) stopSession("手机页面加载失败（" + detail + "）。请点击「重试连接已配对电脑」；若仍失败，请更新 Android 系统 WebView 后重试。");
      }
    }));
    pageTrusted = true; state.setText("电脑身份已验证，正在加载手机页面…");
    pageTimeout = () -> {
      if (web == phone) stopSession("手机页面加载超时。请点击「重试连接已配对电脑」；若仍失败，请更新 Android 系统 WebView 后重试。");
    };
    pageUi.postDelayed(pageTimeout, 15000);
    phone.loadUrl(LOCAL_PAGE);
  }
  static boolean trustedUrl(String value) { return LOCAL_PAGE.equals(value); }
  private static boolean localOrigin(Uri origin) {
    if (origin == null) return false;
    return "https".equals(origin.getScheme()) && "appassets.androidplatform.net".equals(origin.getHost())
        && (origin.getPort() == -1 || origin.getPort() == 443) && origin.getUserInfo() == null
        && (origin.getPath() == null || origin.getPath().isEmpty() || "/".equals(origin.getPath()))
        && origin.getQuery() == null && origin.getFragment() == null;
  }
  private boolean mayUseMicrophone(PermissionRequest request) {
    return foreground && hasWindowFocus() && pageTrusted && paired != null && client != null && web != null
        && trustedUrl(web.getUrl()) && localOrigin(request.getOrigin())
        && request.getResources().length == 1 && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(request.getResources()[0]);
  }
  private void requestAudio(PermissionRequest request) {
    if (mayUseMicrophone(request) && ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
      request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
    } else {
      request.deny();
      if (web != null && pageTrusted) stopSession("麦克风权限不可用，请点击重试连接并完成授权。");
    }
  }
  private void connectAfterPermission() {
    if (permissionConnect != null && !microphonePermissionPending && foreground && hasWindowFocus()) {
      String value = permissionConnect; permissionConnect = null; connect(value);
    }
  }
  @Override public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] results) {
    super.onRequestPermissionsResult(requestCode, permissions, results);
    if (requestCode != AUDIO_PERMISSION) return;
    microphonePermissionPending = false;
    if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) connectAfterPermission();
    else {
      permissionConnect = null;
      state.setText("未获得麦克风权限，尚未连接电脑。请重试授权；如系统不再提示，请在系统设置中允许轻说使用麦克风。");
    }
  }
  private void clearPageTimeout() {
    if (pageTimeout != null) { pageUi.removeCallbacks(pageTimeout); pageTimeout = null; }
  }
  private void stopSession(String message) {
    clearPageTimeout();
    if (localPage != null) { localPage.revoke(); localPage = null; }
    generation++; loading = false; pageTrusted = false;
    permissionConnect = null;
    PinnedLanClient fetching = inFlight.getAndSet(null); if (fetching != null) fetching.dispose();

    if (web != null) {
      web.evaluateJavascript("window.dispatchEvent(new Event('qingshuo-pause'));", null);
      web.stopLoading(); web.setWebChromeClient(null); web.setWebViewClient(new WebViewClient());
      if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) WebViewCompat.removeWebMessageListener(web, "QingshuoNative");
      layout.removeView(web); web.destroy(); web = null;
    }
    if (bridge != null) { bridge.dispose(); bridge = null; }
    if (client != null) { client.dispose(); client = null; }
    if (home != null) home.setVisibility(View.VISIBLE);
    if (state != null) state.setText(message);
  }
  @Override protected void onResume() { super.onResume(); foreground = true; connectScanned(); connectAfterPermission(); }
  @Override protected void onPause() {
    foreground = false;
    if (web != null || loading) stopSession("已断开连接，录音中的采集已取消；已提交的录音仍可能在电脑上完成处理。回来后请点击「重试连接已配对电脑」。");
    super.onPause();
  }
  @Override public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (!hasFocus && (web != null || loading)) stopSession("已断开连接，录音中的采集已取消；已提交的录音仍可能在电脑上完成处理。请点击重试连接。");
    if (hasFocus) { connectScanned(); connectAfterPermission(); }
  }
  @Override protected void onStop() {
    permissionConnect = null;
    super.onStop();
  }
  @Override public void onBackPressed() {
    if (web != null || loading) stopSession("已断开连接，录音中的采集已取消；已提交的录音仍可能在电脑上完成处理。可重试或换电脑。"); else super.onBackPressed();
  }
  @Override protected void onDestroy() {
    destroyed = true; stopSession("已断开");
    if (registered) networks.unregisterNetworkCallback(networkCallback);
    worker.shutdownNow(); super.onDestroy();
  }
}
