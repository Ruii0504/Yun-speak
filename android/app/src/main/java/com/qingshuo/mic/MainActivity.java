package com.qingshuo.mic;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.Intent;
import android.provider.Settings;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.drawable.GradientDrawable;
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
import android.widget.FrameLayout;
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
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** LAN-only production entry. */
public class MainActivity extends AppCompatActivity {
  static final String LOCAL_ORIGIN = LocalPhonePage.ORIGIN;
  static final String LOCAL_PAGE = LocalPhonePage.URL;
  private static final String PREFS = "qingshuo-lan";
  private static final int AUDIO_PERMISSION = 42;
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private LinearLayout layout;
  private ScrollView home;
  private TextView state, savedComputer, pairingHint;
  private EditText fullLink;
  private Button reconnect, updateButton;
  private TextView versionText, updateMessage;
  private AndroidUpdateManager updateManager;
  private AndroidUpdateManager.UpdateInfo pendingUpdate;
  private File downloadedUpdate;
  private AndroidUpdateManager.Manifest installManifest;
  private boolean updateCheckRunning, updateDownloadRunning, updateVerifyRunning;
  private boolean waitingInstallPermission, installPermissionResumed, showingInstallResult;
  private int updateGeneration;
  private final Runnable silentUpdate = () -> checkForUpdate(false);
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
    if (result.getContents() == null) { resetHomeScroll(); state.setText("扫码已取消，可重新扫码或填写完整链接。"); return; }
    scanned = result.getContents();
    fullLink.setText(scanned);
    resetHomeScroll();
    connectScanned();
  });
  private final ConnectivityManager.NetworkCallback networkCallback = new ConnectivityManager.NetworkCallback() {
    @Override public void onLost(@NonNull Network network) {
      runOnUiThread(() -> { if (client != null && client.network != null && network.equals(client.network)) stopSession("局域网已断开，请恢复同一 Wi-Fi 后重试连接。"); });
    }
    @Override public void onLinkPropertiesChanged(@NonNull Network network, @NonNull LinkProperties properties) {
      runOnUiThread(() -> {
        if (client != null && client.network != null && network.equals(client.network) && !PinnedLanClient.matches(networks, network, client.pairing))
          stopSession("局域网地址已变化，请检查同一 Wi-Fi 后重试连接。");
      });
    }
  };

  @Override public void onCreate(Bundle stateBundle) {
    super.onCreate(stateBundle);
    networks = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
    updateManager = new AndroidUpdateManager(this);
    buildHome();
    if (stateBundle != null) {
      String fileName = stateBundle.getString("install-apk-name", "");
      if (fileName.matches("qingshuo-[0-9a-f]{64}\\.apk")) {
        downloadedUpdate = new File(new File(getFilesDir(), "updates"), fileName);
        installManifest = AndroidUpdateManager.restoreManifest(stateBundle.getString("install-manifest"), downloadedUpdate);
        waitingInstallPermission = stateBundle.getBoolean("waiting-install-permission");
        setInstallButton();
      }
    }
    try {
      String saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString("computer", "");
      if (saved != null && !saved.isEmpty()) paired = LanPairing.parse(saved);
    } catch (IllegalArgumentException ignored) { getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove("computer").apply(); }
    updateSaved();
    try {
      NetworkRequest request = new NetworkRequest.Builder()
          .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
          .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
          .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET).build();
      networks.registerNetworkCallback(request, networkCallback); registered = true;
    } catch (RuntimeException ignored) { state.setText("网络状态监听不可用，连接时仍会检查实际网段。"); }
  }
  private int dp(float value) {
    return Math.round(value * getResources().getDisplayMetrics().density);
  }
  private TextView label(String text, float size, int color) {
    TextView view = new TextView(this);
    view.setText(text); view.setTextSize(size); view.setTextColor(color);
    return view;
  }
  private Button button(String text, LinearLayout parent, View.OnClickListener action) {
    Button button = new Button(this); button.setText(text); button.setAllCaps(false);
    button.setMinHeight(getResources().getDimensionPixelSize(R.dimen.qs_touch_target));
    button.setTextColor(getResources().getColor(R.color.qs_accent));
    button.setBackgroundColor(Color.TRANSPARENT);
    button.setOnClickListener(action); parent.addView(button); return button;
  }
  private Button styledButton(String text, LinearLayout parent, boolean primary, View.OnClickListener action) {
    Button button = new Button(this);
    button.setText(text); button.setAllCaps(false); button.setTextSize(14); button.setMinHeight(getResources().getDimensionPixelSize(R.dimen.qs_touch_target));
    button.setPadding(dp(16), 0, dp(16), 0); button.setOnClickListener(action);
    GradientDrawable background = new GradientDrawable();
    background.setCornerRadius(getResources().getDimension(R.dimen.qs_control_radius));
    background.setColor(primary ? Color.rgb(12, 23, 84) : Color.WHITE);
    if (!primary) { background.setStroke(dp(1), Color.rgb(220, 226, 239)); button.setTextColor(Color.rgb(12, 23, 84)); }
    else button.setTextColor(Color.WHITE);
    button.setBackground(background);
    LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, LinearLayout.LayoutParams.WRAP_CONTENT);
    params.topMargin = dp(10); parent.addView(button, params); return button;
  }
  private void buildHome() {
    final int navy = Color.rgb(12, 23, 84), bodyColor = Color.rgb(32, 35, 51), muted = Color.rgb(100, 104, 121);
    int pad = dp(20);
    layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL); layout.setBackgroundColor(Color.rgb(249, 248, 246));
    LinearLayout bar = new LinearLayout(this); bar.setGravity(Gravity.CENTER_VERTICAL); bar.setPadding(pad, dp(18), pad, dp(12));
    ImageView logo = new ImageView(this); logo.setImageResource(R.drawable.qingshuo_mark); bar.addView(logo, new LinearLayout.LayoutParams(dp(34), dp(34)));
    LinearLayout brand = new LinearLayout(this); brand.setOrientation(LinearLayout.VERTICAL); brand.setPadding(dp(10), 0, 0, 0);
    brand.addView(label("\u8f7b\u8bf4", 16, navy)); brand.addView(label("\u624b\u673a\u9ea6\u514b\u98ce", 11, muted));
    bar.addView(brand, new LinearLayout.LayoutParams(0, -2, 1));
    button("\u6362\u7535\u8111", bar, v -> changeComputer()); layout.addView(bar);

    LinearLayout statusRow = new LinearLayout(this); statusRow.setGravity(Gravity.CENTER_VERTICAL); statusRow.setPadding(pad, dp(8), pad, dp(8));
    TextView dot = label("\u25cf", 13, muted); statusRow.addView(dot);
    state = label("\u8bf7\u5728\u7535\u8111\u5f00\u542f\u300c\u624b\u673a\u5f53\u9ea6\u514b\u98ce\u300d\uff0c\u4e24\u7aef\u8fde\u63a5\u540c\u4e00\u5c40\u57df\u7f51\u3002", 13, muted); state.setPadding(dp(7), 0, 0, 0); statusRow.addView(state, new LinearLayout.LayoutParams(0, -2, 1));
    layout.addView(statusRow);

    home = new ScrollView(this); home.setFillViewport(true);
    LinearLayout body = new LinearLayout(this); body.setOrientation(LinearLayout.VERTICAL); body.setPadding(pad, dp(18), pad, dp(22));
    TextView eyebrow = label("\u58f0\u843d\u6210\u5b57", 12, muted); eyebrow.setLetterSpacing(.12f); body.addView(eyebrow);
    TextView heading = label("\u628a\u624b\u673a\u5f53\u4f5c\u9ea6\u514b\u98ce", 27, navy); heading.setTypeface(null, android.graphics.Typeface.BOLD); heading.setPadding(0, dp(8), 0, 0); body.addView(heading);
    TextView help = label("\u5728\u7535\u8111\u4e0a\u5f00\u542f\u624b\u673a\u9ea6\u514b\u98ce\uff0c\u624b\u673a\u91c7\u96c6\u58f0\u97f3\uff0c\u7535\u8111\u8d1f\u8d23\u8bc6\u522b\u548c\u843d\u5b57\u3002", 14, muted); help.setLineSpacing(0, 1.35f); help.setPadding(0, dp(10), 0, dp(18)); body.addView(help);

    FrameLayout pairingFrame = new FrameLayout(this); pairingFrame.setPadding(dp(12), dp(12), dp(12), dp(12));
    pairingFrame.addView(new PairingFrameView(this), new FrameLayout.LayoutParams(-1, dp(150)));
    pairingHint = label(paired == null ? "\u626b\u63cf\u7535\u8111\u4e0a\u7684\u914d\u5bf9\u4e8c\u7ef4\u7801" : "\u5df2\u8bb0\u4f4f\u4e00\u53f0\u7535\u8111", 14, navy); pairingHint.setGravity(Gravity.CENTER); pairingFrame.addView(pairingHint, new FrameLayout.LayoutParams(-1, dp(150)));
    LinearLayout.LayoutParams frameParams = new LinearLayout.LayoutParams(-1, dp(174)); frameParams.bottomMargin = dp(4); body.addView(pairingFrame, frameParams);

    styledButton("\u626b\u7801\u914d\u5bf9\u7535\u8111", body, true, v -> {
      stopSession("\u5c06\u955c\u5934\u5bf9\u51c6\u7535\u8111\u4e0a\u7684\u914d\u5bf9\u4e8c\u7ef4\u7801\u3002");
      scanner.launch(new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("\u626b\u63cf\u8f7b\u8bf4\u7535\u8111\u7aef\u7684\u5c40\u57df\u7f51\u914d\u5bf9\u4e8c\u7ef4\u7801").setBeepEnabled(false).setOrientationLocked(true));
    });
    TextView linkHelp = label("也可以粘贴完整链接", 14, navy);
    linkHelp.setPadding(0, dp(20), 0, dp(4)); body.addView(linkHelp);
    TextView fingerprint = label("保留末尾的 #fp= 证书指纹。请勿分享配对链接。", 12, muted);
    fingerprint.setLineSpacing(0, 1.3f); body.addView(fingerprint);
    fullLink = new EditText(this); fullLink.setHint("\u5b8c\u6574\u94fe\u63a5\uff1ahttps://192.168\u2026:\u7aef\u53e3/?t=\u2026#fp=\u2026"); fullLink.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI | InputType.TYPE_TEXT_FLAG_MULTI_LINE); fullLink.setMaxLines(3); fullLink.setTextSize(16);
    fullLink.setTextColor(bodyColor); fullLink.setHintTextColor(muted);
    fullLink.setMinHeight(getResources().getDimensionPixelSize(R.dimen.qs_touch_target));
    GradientDrawable field = new GradientDrawable();
    field.setColor(Color.WHITE); field.setStroke(dp(1), muted);
    field.setCornerRadius(getResources().getDimension(R.dimen.qs_control_radius));
    fullLink.setBackground(field); fullLink.setPadding(dp(12), dp(10), dp(12), dp(10));
    fullLink.setOnFocusChangeListener((v, focused) -> field.setStroke(dp(focused ? 2 : 1),
        focused ? getResources().getColor(R.color.qs_accent) : muted));
    if (Build.VERSION.SDK_INT >= 26) fullLink.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
    fullLink.setContentDescription("\u5b8c\u6574\u5c40\u57df\u7f51\u914d\u5bf9\u94fe\u63a5\uff0c\u5305\u542b\u914d\u5bf9\u4ee4\u724c\u548c\u8bc1\u4e66\u6307\u7eb9");
    LinearLayout.LayoutParams linkParams = new LinearLayout.LayoutParams(-1, LinearLayout.LayoutParams.WRAP_CONTENT); linkParams.topMargin = dp(12); body.addView(fullLink, linkParams);
    styledButton("\u4f7f\u7528\u5b8c\u6574\u94fe\u63a5\u914d\u5bf9  \u203a", body, false, v -> connect(fullLink.getText().toString().trim()));

    TextView access = label("扫码时需要相机权限。连接前会请求麦克风权限，授权不会开始录音。", 12, muted);
    access.setLineSpacing(0, 1.35f); access.setPadding(0, dp(12), 0, dp(8)); body.addView(access);
    savedComputer = label("", 13, bodyColor); savedComputer.setPadding(0, dp(20), 0, dp(4)); body.addView(savedComputer);
    reconnect = styledButton("\u91cd\u8bd5\u8fde\u63a5\u5df2\u914d\u5bf9\u7535\u8111", body, true, v -> { if (paired != null) connect(paired.savedUrl()); });
    LinearLayout footer = new LinearLayout(this); footer.setGravity(Gravity.CENTER_VERTICAL); footer.setPadding(0, dp(24), 0, 0);
    versionText = label("录音时请保持应用在前台。\n版本 " + installedVersionName(), 12, muted); versionText.setLineSpacing(0, 1.35f);
    footer.addView(versionText, new LinearLayout.LayoutParams(0, -2, 1));
    updateButton = button("检查更新", footer, v -> checkForUpdate(true));
    updateButton.setLayoutParams(new LinearLayout.LayoutParams(-2, -2));
    body.addView(footer);
    updateMessage = label("", 12, bodyColor);
    updateMessage.setPadding(0, dp(4), 0, 0);
    updateMessage.setVisibility(View.GONE);
    body.addView(updateMessage);
    home.addView(body); layout.addView(home, new LinearLayout.LayoutParams(-1, 0, 1)); setContentView(layout);
  }

  private void updateSaved() {
    if (savedComputer == null) return;
    if (paired == null) {
      savedComputer.setText("\u5c1a\u672a\u914d\u5bf9\u7535\u8111");
      if (pairingHint != null) pairingHint.setText("\u626b\u63cf\u7535\u8111\u4e0a\u7684\u914d\u5bf9\u4e8c\u7ef4\u7801");
    } else {
      savedComputer.setText("\u5df2\u8bb0\u4f4f\u7684\u7535\u8111\n" + paired.host + ":" + paired.port + " \u00b7 \u7b49\u5f85\u8fde\u63a5");
      if (pairingHint != null) pairingHint.setText("\u5df2\u8bb0\u4f4f\u4e00\u53f0\u7535\u8111");
    }
    reconnect.setVisibility(paired == null ? View.GONE : View.VISIBLE);
  }
  private void changeComputer() {
    stopSession("重新扫码或粘贴另一台电脑的完整配对链接。");
    if (paired == null) return;
    AlertDialog dialog = new AlertDialog.Builder(this).setTitle("换电脑").setMessage("验证新电脑后才会替换当前配对。选择「清除配对」会立即移除已记住的电脑。")
        .setPositiveButton("重新扫码", (d, which) -> scanner.launch(new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("扫描新电脑的配对二维码").setBeepEnabled(false).setOrientationLocked(true)))
        .setNeutralButton("清除配对", (d, which) -> {
          dropStaleLanUpdate(null);
          getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove("computer")
              .remove("update-check:" + AndroidUpdateManager.lanSource(paired)).apply();
          paired = null; fullLink.setText(""); updateSaved(); state.setText("已清除配对，请扫码或粘贴完整链接。");
        }).setNegativeButton("取消", null).show();
    dialog.getButton(android.content.DialogInterface.BUTTON_NEUTRAL).setTextColor(getResources().getColor(R.color.qs_danger));
  }
  private void dropStaleLanUpdate(LanPairing replacement) {
    pauseUpdateWork();
    if (downloadedUpdate == null && pendingUpdate != null && pendingUpdate.lanPairing != null
        && (replacement == null || !replacement.savedUrl().equals(pendingUpdate.lanPairing.savedUrl()))) {
      pendingUpdate = null; setCheckButton("检查更新"); updateStatus("");
    }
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
    pauseUpdateWork();
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      permissionConnect = candidate.savedUrl();
      if (!microphonePermissionPending) {
        microphonePermissionPending = true;
        state.setText("请允许麦克风权限，以便连接电脑。授权不会开始录音。");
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
              || (!candidate.isLoopback() && !PinnedLanClient.matches(networks, network, candidate))) { ready.dispose(); return; }
          inFlight.compareAndSet(ready, null);
          loading = false; dropStaleLanUpdate(candidate); paired = candidate; client = ready;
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
          scheduleSilentUpdate();
          state.setText(e instanceof IllegalArgumentException ? e.getMessage()
              : "连接校验失败：确认同一 Wi-Fi、电脑在线及设备时间。证书变化需重新扫码，应用不会忽略证书错误。");
        });
      }
    });
  }
  private String installedVersionName() {
    try {
      String value = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
      if (value != null && !value.isEmpty()) return value;
    } catch (PackageManager.NameNotFoundException ignored) { }
    return "未知版本";
  }
  private void setUpdateButton(String text, boolean enabled, View.OnClickListener action) {
    updateButton.setText(text); updateButton.setEnabled(enabled); updateButton.setOnClickListener(action);
  }
  private void setCheckButton(String text) { setUpdateButton(text, true, v -> checkForUpdate(true)); }
  private void setInstallButton() { setUpdateButton("安装更新", true, v -> installDownloadedUpdate()); }
  private void setDownloadButton(String text) { setUpdateButton(text, true, v -> downloadUpdate()); }
  private void updateStatus(String message) {
    updateMessage.setText(message);
    updateMessage.setVisibility(message.isEmpty() ? View.GONE : View.VISIBLE);
  }
  private boolean updateHomeVisible() {
    return !destroyed && foreground && web == null && !loading && home.getVisibility() == View.VISIBLE;
  }
  private boolean updateHomeActive() {
    return updateHomeVisible() && hasWindowFocus() && !microphonePermissionPending && permissionConnect == null && scanned == null;
  }
  private boolean updateIsRateLimited(String source, long now) {
    long last = getSharedPreferences(PREFS, MODE_PRIVATE).getLong("update-check:" + source, 0L);
    return UpdateSourceSelection.isThrottled(now, last);
  }
  private void updateUi(int operation, Runnable action) {
    runOnUiThread(() -> { if (operation == updateGeneration && updateHomeVisible()) action.run(); });
  }
  private void checkForUpdate(boolean manual) {
    if (!updateHomeActive() || updateCheckRunning || updateDownloadRunning || updateVerifyRunning || waitingInstallPermission) return;
    final LanPairing pair = paired;
    if (!manual && (pair == null || pendingUpdate != null || downloadedUpdate != null || showingInstallResult)) return;
    long now = System.currentTimeMillis();
    boolean allowLan = pair != null && (manual || !updateIsRateLimited(AndroidUpdateManager.lanSource(pair), now));
    if (UpdateSourceSelection.shouldSkipSilentCheck(pair != null, manual, allowLan)) return;
    boolean allowGithub = manual || !updateIsRateLimited(AndroidUpdateManager.GITHUB_SOURCE, now);
    if (!allowLan && !allowGithub) return;
    if (manual) showingInstallResult = false;
    updateCheckRunning = true;
    pendingUpdate = null; downloadedUpdate = null; installManifest = null;
    int operation = ++updateGeneration;
    setUpdateButton(manual ? "检查中…" : "检查更新", false, null);
    if (manual) updateStatus("正在检查更新…");
    updateManager.check(pair, allowLan, allowGithub, new AndroidUpdateManager.Listener() {
      @Override public void checked(String source, AndroidUpdateManager.CheckOutcome outcome, AndroidUpdateManager.UpdateInfo update) {
        updateUi(operation, () -> {
          // Only a completed, still-current operation throttles its actual source.
          getSharedPreferences(PREFS, MODE_PRIVATE).edit().putLong("update-check:" + source, System.currentTimeMillis()).apply();
          updateCheckRunning = false;
          if (outcome != AndroidUpdateManager.CheckOutcome.FOUND) {
            setCheckButton("检查更新");
            updateStatus(outcome == AndroidUpdateManager.CheckOutcome.UNAVAILABLE ? "暂无可用更新" : manual ? "已是最新版本" : "");
            return;
          }
          pendingUpdate = update;
          String size = String.format(java.util.Locale.ROOT, "%.1f MB", update.manifest.apkSize / 1048576.0);
          String notes = update.manifest.releaseNotes;
          updateStatus("发现新版 " + update.manifest.versionName + "（约 " + size + "）" + (notes.isEmpty() ? "" : "\n" + notes));
          setDownloadButton("下载更新");
        });
      }
      @Override public void failed(String message, boolean recheck) {
        updateUi(operation, () -> {
          updateCheckRunning = false; setCheckButton(manual ? "重试检查" : "检查更新"); updateStatus(manual ? message : "");
        });
      }
    });
  }
  private void downloadUpdate() {
    if (!updateHomeActive() || pendingUpdate == null || updateCheckRunning || updateDownloadRunning || updateVerifyRunning) return;
    LanPairing source = pendingUpdate.lanPairing;
    if (source != null && (paired == null || !source.savedUrl().equals(paired.savedUrl()))) {
      pendingUpdate = null; setCheckButton("重新检查更新"); updateStatus("电脑配对已变化，请重新检查更新"); return;
    }
    int operation = ++updateGeneration;
    updateDownloadRunning = true;
    setUpdateButton("取消下载", true, v -> pauseUpdateWork());
    updateStatus("下载中 0%");
    updateManager.download(pendingUpdate, new AndroidUpdateManager.Listener() {
      @Override public void progress(int percent) { updateUi(operation, () -> updateStatus("下载中 " + percent + "%")); }
      @Override public void verifying() { updateUi(operation, () -> updateStatus("校验中…")); }
      @Override public void failed(String message, boolean recheck) {
        updateUi(operation, () -> {
          updateDownloadRunning = false; updateStatus(message);
          if (recheck) { pendingUpdate = null; setCheckButton("重新检查更新"); } else setDownloadButton("重试下载");
        });
      }
      @Override public void downloaded(File apk, AndroidUpdateManager.Manifest manifest) {
        updateUi(operation, () -> {
          updateDownloadRunning = false; pendingUpdate = null; downloadedUpdate = apk; installManifest = manifest;
          setInstallButton(); updateStatus("更新已下载，点击安装");
        });
      }
    });
  }
  private void pauseUpdateWork() {
    if (!updateCheckRunning && !updateDownloadRunning && !updateVerifyRunning) return;
    ++updateGeneration;
    updateManager.cancel();
    if (updateDownloadRunning) { setDownloadButton("继续下载"); updateStatus("已暂停下载，可继续下载"); }
    else if (updateVerifyRunning) { setInstallButton(); updateStatus("安装校验已暂停，可再次点击安装"); }
    else { setCheckButton("检查更新"); updateStatus(""); }
    updateCheckRunning = false; updateDownloadRunning = false; updateVerifyRunning = false;
  }
  private void installDownloadedUpdate() {
    if (!updateHomeActive() || waitingInstallPermission || updateCheckRunning || updateDownloadRunning || updateVerifyRunning) return;
    if (downloadedUpdate == null) { setCheckButton("检查更新"); return; }
    int operation = ++updateGeneration;
    updateVerifyRunning = true;
    setUpdateButton("校验中…", false, null);
    updateStatus("正在校验更新包…");
    updateManager.validateForInstall(installManifest, downloadedUpdate, paired, new AndroidUpdateManager.Listener() {
      @Override public void failed(String message, boolean recheck) {
        updateUi(operation, () -> {
          updateVerifyRunning = false; downloadedUpdate = null; installManifest = null;
          setCheckButton("重新检查更新"); updateStatus(message);
        });
      }
      @Override public void verified(File apk, AndroidUpdateManager.Manifest manifest) {
        updateUi(operation, () -> {
          updateVerifyRunning = false; installManifest = manifest; setInstallButton();
          if (!updateHomeActive()) { updateStatus("更新已下载，点击安装"); return; }
          launchVerifiedInstall(apk, manifest.versionCode);
        });
      }
    });
  }
  private void launchVerifiedInstall(File apk, long versionCode) {
    try {
      if (!updateManager.canRequestPackageInstalls()) {
        waitingInstallPermission = true; installPermissionResumed = false;
        updateStatus("等待未知来源授权");
        startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
        return;
      }
      Intent intent = updateManager.installIntent(apk);
      // Persist before launch so a successful self-replacement can be verified by the next process.
      if (!getSharedPreferences(PREFS, MODE_PRIVATE).edit().putLong("pending-install-version", versionCode).commit())
        throw new IllegalStateException("Cannot persist install state");
      startActivity(intent);
      updateStatus("等待系统安装确认");
    } catch (RuntimeException ignored) {
      waitingInstallPermission = false; installPermissionResumed = false;
      getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove("pending-install-version").apply();
      updateStatus("安装失败，请重试");
    }
  }
  private void finishInstallPermissionReturn() {
    // onResume can run before this Activity regains window focus.
    if (!waitingInstallPermission || !installPermissionResumed || !updateHomeActive()) return;
    waitingInstallPermission = false; installPermissionResumed = false;
    showingInstallResult = true;
    if (updateManager.canRequestPackageInstalls()) installDownloadedUpdate(); // Revalidate after returning from Settings.
    else updateStatus("尚未授权安装，可再次点击安装更新");
  }
  private void checkPendingInstall() {
    long pending = getSharedPreferences(PREFS, MODE_PRIVATE).getLong("pending-install-version", 0L);
    if (pending <= 0L) return;
    showingInstallResult = true;
    getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove("pending-install-version").apply();
    if (updateManager.currentVersionCode() >= pending) {
      downloadedUpdate = null; installManifest = null; pendingUpdate = null; setCheckButton("检查更新");
      versionText.setText("录音时请保持应用在前台。\n版本 " + installedVersionName());
      updateStatus("安装已完成");
    } else updateStatus("尚未完成安装");
  }
  @Override protected void onSaveInstanceState(@NonNull Bundle outState) {
    super.onSaveInstanceState(outState);
    if (downloadedUpdate != null) {
      outState.putBoolean("waiting-install-permission", waitingInstallPermission);
      outState.putString("install-apk-name", downloadedUpdate.getName());
      outState.putString("install-manifest", AndroidUpdateManager.saveManifest(installManifest));
    }
  }
  private void scheduleSilentUpdate() {
    pageUi.removeCallbacks(silentUpdate);
    if (!destroyed) pageUi.postDelayed(silentUpdate, 500L);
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
    phone.setBackgroundColor(getResources().getColor(R.color.qs_canvas));
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) throw new IllegalStateException("Secure bridge unavailable");
    WebViewCompat.addWebMessageListener(phone, "QingshuoNative", Collections.singleton(LOCAL_ORIGIN), (view, message, source, mainFrame, reply) -> {
      if (client != null && !client.pairing.isLoopback() && !PinnedLanClient.matches(networks, client.network, client.pairing)) { stopSession("局域网已变化，请重试连接。"); return; }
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
    showingInstallResult = false;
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
      state.setText("麦克风权限未允许，尚未连接电脑。请重试授权；如系统不再提示，请在系统设置中允许轻说使用麦克风。");
    }
  }
  private void clearPageTimeout() {
    if (pageTimeout != null) { pageUi.removeCallbacks(pageTimeout); pageTimeout = null; }
  }
  private void resetHomeScroll() {
    fullLink.clearFocus();
    home.post(() -> home.scrollTo(0, 0));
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
    if (home != null) {
      home.setVisibility(View.VISIBLE);
      resetHomeScroll();
    }
    if (state != null) state.setText(message);
    scheduleSilentUpdate();
  }
  @Override protected void onResume() {
    super.onResume(); foreground = true; installPermissionResumed = waitingInstallPermission;
    checkPendingInstall(); connectScanned(); connectAfterPermission(); finishInstallPermissionReturn(); scheduleSilentUpdate();
  }
  @Override protected void onPause() {
    foreground = false; showingInstallResult = false;
    pageUi.removeCallbacks(silentUpdate);
    pauseUpdateWork();
    if (web != null || loading) stopSession("已断开连接，录音中的采集已取消；已提交的录音仍可能在电脑上完成处理。回来后请点击「重试连接已配对电脑」。");
    super.onPause();
  }
  @Override public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (!hasFocus && (web != null || loading)) stopSession("已断开连接，录音中的采集已取消；已提交的录音仍可能在电脑上完成处理。请点击重试连接。");
    if (hasFocus) { connectScanned(); connectAfterPermission(); finishInstallPermissionReturn(); scheduleSilentUpdate(); }
  }
  @Override protected void onStop() {
    permissionConnect = null;
    super.onStop();
  }
  @Override public void onBackPressed() {
    if (web != null || loading) stopSession("已断开连接，录音中的采集已取消；已提交的录音仍可能在电脑上完成处理。可重试或换电脑。"); else super.onBackPressed();
  }
  @Override protected void onDestroy() {
    destroyed = true; pageUi.removeCallbacks(silentUpdate); stopSession("已断开");
    if (registered) networks.unregisterNetworkCallback(networkCallback);
    worker.shutdownNow(); if (updateManager != null) updateManager.shutdown(); super.onDestroy();
  }
  private static final class PairingFrameView extends View {
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    PairingFrameView(android.content.Context context) { super(context); paint.setColor(Color.rgb(194, 201, 220)); paint.setStrokeWidth(4f); paint.setStyle(Paint.Style.STROKE); }
    @Override protected void onDraw(Canvas canvas) {
      super.onDraw(canvas); float inset = 2f, length = Math.min(getWidth(), getHeight()) * .16f;
      float left = inset, top = inset, right = getWidth() - inset, bottom = getHeight() - inset;
      canvas.drawLine(left, top + length, left, top, paint); canvas.drawLine(left, top, left + length, top, paint);
      canvas.drawLine(right - length, top, right, top, paint); canvas.drawLine(right, top, right, top + length, paint);
      canvas.drawLine(left, bottom - length, left, bottom, paint); canvas.drawLine(left, bottom, left + length, bottom, paint);
      canvas.drawLine(right - length, bottom, right, bottom, paint); canvas.drawLine(right, bottom - length, right, bottom, paint);
    }
  }

}
