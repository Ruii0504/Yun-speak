package com.qingshuo.mic;

import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.StatFs;
import android.system.Os;
import androidx.core.content.FileProvider;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Foreground-only updater; all networking and package verification are off the UI thread. */
final class AndroidUpdateManager {
  static final String GITHUB_SOURCE = "github";
  private static final String PACKAGE_NAME = "com.qingshuo.mic";
  private static final String APK_MIME = "application/vnd.android.package-archive";
  private static final long MAX_APK_SIZE = 200L * 1024 * 1024;
  private static final long MAX_SAFE_INTEGER = 9007199254740991L;
  private static final long FREE_SPACE_MARGIN = 50L * 1024 * 1024;
  private static final int MANIFEST_LIMIT = 256 * 1024;
  private static final String LAN_APK_PATH = "/android-update/qingshuo-mic.apk";
  private static final String GITHUB_API = "https://api.github.com/repos/Ruii0504/Yun-speak/releases?per_page=100&page=";
  private static final String GITHUB_ASSETS = "https://github.com/Ruii0504/Yun-speak/releases/download/";

  enum CheckOutcome { LATEST, UNAVAILABLE, FOUND }

  interface Listener {
    default void checked(String source, CheckOutcome outcome, UpdateInfo update) { }
    default void progress(int percent) { }
    default void verifying() { }
    default void failed(String message, boolean recheck) { }
    default void downloaded(File apk, Manifest manifest) { }
    default void verified(File apk, Manifest manifest) { }
  }

  static final class Manifest {
    final String packageName, versionName, sha256, certificateSha256, downloadPath, releaseNotes, publishedAt;
    final long versionCode, minAppVersionCode, apkSize;
    final int minSdk;
    Manifest(String packageName, long versionCode, String versionName, long minAppVersionCode, int minSdk, long apkSize,
        String sha256, String certificateSha256, String downloadPath, String releaseNotes, String publishedAt) {
      this.packageName = packageName; this.versionCode = versionCode; this.versionName = versionName;
      this.minAppVersionCode = minAppVersionCode; this.minSdk = minSdk; this.apkSize = apkSize;
      this.sha256 = sha256; this.certificateSha256 = certificateSha256; this.downloadPath = downloadPath;
      this.releaseNotes = releaseNotes; this.publishedAt = publishedAt;
    }
  }

  // Saved instance state keeps the original verification inputs, not just a filename/version.
  static String saveManifest(Manifest manifest) {
    if (manifest == null) return null;
    try {
      return new JSONObject().put("protocol", 1).put("available", true).put("packageName", manifest.packageName)
          .put("versionCode", manifest.versionCode).put("versionName", manifest.versionName)
          .put("minAppVersionCode", manifest.minAppVersionCode).put("minSdk", manifest.minSdk)
          .put("apkSize", manifest.apkSize).put("sha256", manifest.sha256).put("certificateSha256", manifest.certificateSha256)
          .put("downloadPath", manifest.downloadPath).put("releaseNotes", manifest.releaseNotes)
          .put("publishedAt", manifest.publishedAt).toString();
    } catch (JSONException impossible) { return null; }
  }

  static Manifest restoreManifest(String saved, File apk) {
    if (saved == null) return null;
    try {
      Manifest manifest = parseManifest(new JSONObject(saved));
      return manifest != null && apk.getName().equals(apkName(manifest)) ? manifest : null;
    } catch (Exception ignored) { return null; }
  }

  private static String apkName(Manifest manifest) { return "qingshuo-" + manifest.sha256 + ".apk"; }

  static final class UpdateInfo {
    final Manifest manifest;
    final HttpUrl githubManifest, githubAsset;
    final LanPairing lanPairing;
    UpdateInfo(Manifest manifest, HttpUrl githubManifest, HttpUrl githubAsset, LanPairing lanPairing) {
      this.manifest = manifest; this.githubManifest = githubManifest; this.githubAsset = githubAsset;
      this.lanPairing = lanPairing;
    }
  }

  /** A cancellation belongs to exactly one operation, including requests not yet started. */
  private static final class Operation {
    private volatile boolean cancelled;
    private Call call;
    synchronized Call bind(Call next) throws IOException { ensureActive(); return call = next; }
    synchronized void cancel() { cancelled = true; if (call != null) call.cancel(); }
    void ensureActive() throws IOException { if (cancelled) throw new InterruptedIOException(); }
  }

  private final Context context;
  private final ConnectivityManager connectivity;
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private final OkHttpClient github = new OkHttpClient.Builder()
      .followRedirects(false).followSslRedirects(false)
      .connectTimeout(10, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
      .callTimeout(20, TimeUnit.SECONDS).retryOnConnectionFailure(false).build();
  private final OkHttpClient githubDownload = github.newBuilder().callTimeout(15, TimeUnit.MINUTES).build();
  private Operation active;

  AndroidUpdateManager(Context context) {
    this.context = context.getApplicationContext();
    this.connectivity = (ConnectivityManager) this.context.getSystemService(Context.CONNECTIVITY_SERVICE);
  }
  static String lanSource(LanPairing pair) { return pair == null ? "lan:none" : "lan:" + pair.origin; }

  private Operation start() { cancel(); return active = new Operation(); } // Called only from the Activity UI thread.
  void cancel() { if (active != null) { active.cancel(); active = null; } }
  void shutdown() { cancel(); worker.shutdownNow(); github.connectionPool().evictAll(); }

  void check(LanPairing paired, boolean allowLan, boolean allowGithub, Listener listener) {
    Operation op = start();
    worker.execute(() -> {
      try {
        UpdateSourceSelection.Result<UpdateInfo> result = selectUpdate(op, allowLan ? paired : null, allowGithub);
        UpdateInfo update = result.update;
        CheckOutcome outcome = CheckOutcome.UNAVAILABLE;
        if (update != null) {
          long installed = currentVersionCode();
          if (installed <= 0) throw new UpdateException("无法读取当前版本，请稍后重试", true);
          if (update.manifest.versionCode <= installed) outcome = CheckOutcome.LATEST;
          else if (update.manifest.minAppVersionCode <= installed && update.manifest.minSdk <= Build.VERSION.SDK_INT)
            outcome = CheckOutcome.FOUND;
        }
        op.ensureActive();
        listener.checked(result.fromLan ? lanSource(paired) : GITHUB_SOURCE, outcome, update);
      } catch (Exception ignored) {
        if (!op.cancelled) listener.failed("检查更新失败，请稍后重试", true);
      }
    });
  }

  private UpdateSourceSelection.Result<UpdateInfo> selectUpdate(Operation op, LanPairing paired, boolean allowGithub)
      throws Exception {
    return UpdateSourceSelection.select(paired == null ? null : () -> {
      op.ensureActive();
      try (PinnedLanClient lan = openLan(op, paired)) {
        Manifest manifest = fetchLanManifest(op, lan);
        return manifest == null ? null : new UpdateInfo(manifest, null, null, paired);
      }
    }, allowGithub ? () -> {
      op.ensureActive();
      return findGithubUpdate(op);
    } : null);
  }

  private PinnedLanClient openLan(Operation op, LanPairing pairing) throws Exception {
    op.ensureActive();
    return new PinnedLanClient(pairing, PinnedLanClient.findNetwork(connectivity, pairing));
  }

  private Manifest fetchLanManifest(Operation op, PinnedLanClient lan) throws Exception {
    LanPairing paired = lan.pairing;
    Request request = request(paired.androidUpdateManifestUrl(), "application/json")
        .header("Host", paired.host + ":" + paired.port).header("Accept-Encoding", "identity").build();
    Manifest manifest = fetchManifest(op, lan.updateClient(), request, true);
    if (manifest != null && !LAN_APK_PATH.equals(manifest.downloadPath)) throw new IOException("manifest LAN path");
    return manifest;
  }

  void download(UpdateInfo update, Listener listener) {
    Operation op = start();
    worker.execute(() -> {
      File dir = new File(context.getFilesDir(), "updates");
      File apk = null;
      boolean verifying = false, manifestConfirmed = false;
      // Re-select and pin the current network on every download/resume. Never use the check's Network.
      try (PinnedLanClient lan = update.lanPairing == null ? null : openLan(op, update.lanPairing)) {
        op.ensureActive();
        Manifest manifest = refreshDownloadManifest(op, update, lan);
        manifestConfirmed = true;
        long installed = currentVersionCode();
        if (installed <= 0 || manifest.versionCode <= installed || manifest.minAppVersionCode > installed
            || manifest.minSdk > Build.VERSION.SDK_INT)
          throw new UpdateException("当前版本不符合更新条件，请重新检查更新", true);
        File part = new File(dir, "qingshuo-" + manifest.sha256 + ".part");
        apk = new File(dir, apkName(manifest));
        if (!dir.isDirectory() && !dir.mkdirs()) throw new UpdateException("无法创建更新目录");
        op.ensureActive();
        pruneOtherUpdates(dir, part, apk);
        if (apk.isFile() && apk.length() != manifest.apkSize && !apk.delete())
          throw new UpdateException("无法清理无效更新包", true);
        if (part.isFile() && part.length() > manifest.apkSize && !part.delete())
          throw new UpdateException("无法清理无效更新片段", true);
        if (!apk.isFile()) {
          if (part.length() < manifest.apkSize) downloadBytes(op, update, manifest, lan, dir, part, listener);
          op.ensureActive();
          if (!part.isFile() || part.length() != manifest.apkSize) throw new UpdateException("更新包大小不一致", true);
          // Stage under the private .apk filename for PackageManager; only expose it after validation.
          Os.rename(part.getAbsolutePath(), apk.getAbsolutePath());
        }
        verifying = true;
        listener.verifying();
        validateApk(op, apk, manifest);
        listener.downloaded(apk, manifest);
      } catch (Exception e) {
        if (op.cancelled) return;
        if (verifying && apk != null) apk.delete();
        boolean githubSource = update.lanPairing == null;
        boolean recheck = update.lanPairing != null
            || UpdateSourceSelection.requiresRecheckAfterDownloadFailure(githubSource, manifestConfirmed, verifying,
                e instanceof UpdateException && ((UpdateException) e).recheck);
        listener.failed(e instanceof UpdateException ? e.getMessage() : verifying ? "更新包校验失败，请重新检查更新"
            : recheck ? "更新下载失败，请重新检查更新" : "更新下载失败，请重试", recheck);
      }
    });
  }

  void validateForInstall(Manifest original, File apk, LanPairing paired, Listener listener) {
    Operation op = start();
    worker.execute(() -> {
      boolean verifying = false;
      try {
        op.ensureActive();
        if (!apk.isFile()) throw new UpdateException("更新包已不存在，请重新检查更新", true);
        Manifest manifest = original;
        if (manifest == null) {
          // Legacy/missing state must re-fetch a trusted manifest for this exact cached APK.
          UpdateInfo refreshed = selectUpdate(op, paired, true).update;
          if (refreshed == null || !apk.getName().equals(apkName(refreshed.manifest)))
            throw new UpdateException("无法恢复此更新包的清单，请重新检查更新", true);
          manifest = refreshed.manifest;
        }
        verifying = true;
        validateApk(op, apk, manifest);
        listener.verified(apk, manifest);
      } catch (Exception e) {
        if (op.cancelled) return;
        if (verifying) apk.delete(); // An unavailable manifest alone does not prove bytes are corrupt.
        listener.failed(e instanceof UpdateException ? e.getMessage() : verifying ? "更新包校验失败，请重新检查更新"
            : "无法恢复更新清单，请重新检查更新", true);
      }
    });
  }

  private Manifest refreshDownloadManifest(Operation op, UpdateInfo update, PinnedLanClient lan) throws Exception {
    Manifest manifest;
    if (lan != null) {
      manifest = fetchLanManifest(op, lan);
      if (manifest == null) throw new UpdateException("电脑暂无可用更新，请重新检查更新", true);
    } else {
      manifest = fetchManifest(op, github, request(update.githubManifest.toString(), "application/json").build(), false);
    }
    if (manifest == null || !sameManifest(update.manifest, manifest))
      throw new UpdateException("更新清单已变化，请重新检查更新", true);
    return manifest;
  }

  private static boolean sameManifest(Manifest a, Manifest b) {
    return a.packageName.equals(b.packageName) && a.versionCode == b.versionCode && a.versionName.equals(b.versionName)
        && a.minAppVersionCode == b.minAppVersionCode && a.minSdk == b.minSdk && a.apkSize == b.apkSize
        && a.sha256.equals(b.sha256) && java.util.Objects.equals(a.certificateSha256, b.certificateSha256)
        && a.downloadPath.equals(b.downloadPath) && a.releaseNotes.equals(b.releaseNotes) && a.publishedAt.equals(b.publishedAt);
  }

  private void downloadBytes(Operation op, UpdateInfo update, Manifest manifest, PinnedLanClient lan,
      File dir, File part, Listener listener) throws Exception {
    long size = manifest.apkSize;
    long existing = part.length();
    requireSpace(dir, size - existing);
    Request.Builder builder;
    if (lan != null) {
      builder = request(update.lanPairing.androidUpdateApkUrl(), APK_MIME)
          .header("Host", update.lanPairing.host + ":" + update.lanPairing.port);
    } else builder = request(update.githubAsset.toString(), APK_MIME);
    builder.header("Accept-Encoding", "identity");
    if (existing > 0) builder.header("Range", "bytes=" + existing + "-");
    Request request = builder.build();
    try (Response response = lan != null ? execute(op, lan.updateClient(), request) : executeAsset(op, githubDownload, request)) {
      op.ensureActive();
      int code = response.code();
      boolean append = code == 206 && existing > 0;
      if (code != 200 && !append) throw new UpdateException("更新下载失败（HTTP " + code + "）",
          code == 403 || code == 404 || code == 416);
      if (append && !("bytes " + existing + "-" + (size - 1) + "/" + size).equals(response.header("Content-Range")))
        throw new UpdateException("服务器未返回正确的续传范围，请重新检查更新", true);
      if (lan != null && !APK_MIME.equals(response.header("Content-Type"))) throw new UpdateException("电脑暂无可用更新包，请重新检查更新", true);
      if (lan != null && !("\"" + manifest.sha256 + "\"").equals(response.header("ETag")))
        throw new UpdateException("电脑更新包已变化，请重新检查更新", true);
      ResponseBody body = response.body();
      long start = append ? existing : 0;
      long expectedLength = size - start;
      if (body == null || !Long.toString(expectedLength).equals(response.header("Content-Length")) || body.contentLength() != expectedLength)
        throw new UpdateException("更新响应长度不匹配，请重新检查更新", true);
      int percent = (int) (start * 100 / size);
      listener.progress(percent);
      // A 200 response to a resume request truncates the previous part before writing.
      try (InputStream input = body.byteStream(); FileOutputStream output = new FileOutputStream(part, append)) {
        byte[] buffer = new byte[64 * 1024]; int n; long done = start;
        while ((n = input.read(buffer)) != -1) {
          op.ensureActive();
          done += n;
          if (done > size) throw new UpdateException("更新包超过清单大小，请重新检查更新", true);
          output.write(buffer, 0, n);
          int next = (int) (done * 100 / size);
          if (next != percent) { percent = next; listener.progress(percent); }
        }
      }
    }
  }

  Intent installIntent(File apk) {
    Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", apk);
    return new Intent(Intent.ACTION_VIEW).setDataAndType(uri, APK_MIME).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
  }

  boolean canRequestPackageInstalls() {
    return Build.VERSION.SDK_INT < 26 || context.getPackageManager().canRequestPackageInstalls();
  }

  long currentVersionCode() {
    try { return versionCode(context.getPackageManager().getPackageInfo(context.getPackageName(), 0)); }
    catch (Exception ignored) { return 0; }
  }

  private Manifest fetchManifest(Operation op, OkHttpClient client, Request request, boolean lan) throws Exception {
    try (Response response = lan ? execute(op, client, request) : executeAsset(op, client, request)) {
      ResponseBody body = response.body();
      if (response.code() != 200 || body == null || body.contentLength() > MANIFEST_LIMIT) throw new IOException("manifest response");
      if (lan && (body.contentLength() < 0 || body.contentType() == null || !"application/json".equals(body.contentType().type() + "/" + body.contentType().subtype())))
        throw new IOException("manifest headers");
      return parseManifest(new JSONObject(readText(body.byteStream(), MANIFEST_LIMIT)));
    }
  }

  private UpdateInfo findGithubUpdate(Operation op) throws Exception {
    List<ReleaseCandidate> candidates = new ArrayList<>();
    for (int page = 1; ; page++) {
      if (page > 10) throw new IOException("too many release pages");
      Request request = request(GITHUB_API + page, "application/vnd.github+json").build();
      JSONArray releases;
      try (Response response = execute(op, github, request)) {
        if (response.code() != 200 || response.body() == null) throw new IOException("releases unavailable");
        releases = new JSONArray(readText(response.body().byteStream(), 4 * 1024 * 1024));
      }
      for (int i = 0; i < releases.length(); i++) {
        JSONObject release = releases.optJSONObject(i);
        if (release == null || !Boolean.FALSE.equals(release.opt("draft")) || !Boolean.FALSE.equals(release.opt("prerelease"))) continue;
        String tag = release.optString("tag_name", "");
        Version version = Version.parse(tag); // Rejects models-v1 and non-formal tags.
        JSONArray assets = release.optJSONArray("assets");
        if (version == null || assets == null) continue;
        String manifestName = "Qingshuo-Android-update.json", apkName = "Qingshuo-Android-" + tag.substring(1) + ".apk";
        HttpUrl manifestUrl = releaseAsset(assets, tag, manifestName), apkUrl = releaseAsset(assets, tag, apkName);
        if (manifestUrl != null && apkUrl != null) candidates.add(new ReleaseCandidate(version, tag.substring(1), manifestUrl, apkUrl));
      }
      if (releases.length() < 100) break;
    }
    candidates.sort((a, b) -> b.version.compareTo(a.version));
    // Do not install a lower GitHub release when the highest candidate's manifest is broken.
    if (candidates.isEmpty()) return null;
    ReleaseCandidate candidate = candidates.get(0);
    Manifest manifest = fetchManifest(op, github, request(candidate.manifestUrl.toString(), "application/json").build(), false);
    if (manifest == null) return null;
    if (!candidate.versionName.equals(manifest.versionName) || !candidate.apkUrl.toString().equals(manifest.downloadPath))
      throw new IOException("manifest does not match its GitHub release");
    return new UpdateInfo(manifest, candidate.manifestUrl, candidate.apkUrl, null);
  }

  private static HttpUrl releaseAsset(JSONArray assets, String tag, String name) {
    String canonical = GITHUB_ASSETS + tag + "/" + name;
    for (int i = 0; i < assets.length(); i++) {
      JSONObject asset = assets.optJSONObject(i);
      if (asset != null && name.equals(asset.opt("name")) && canonical.equals(asset.opt("browser_download_url")))
        return HttpUrl.parse(canonical);
    }
    return null;
  }

  private static Request.Builder request(String url, String accept) {
    return new Request.Builder().url(url).header("Accept", accept).header("User-Agent", "Qingshuo-Android-Updater");
  }

  private static Response execute(Operation op, OkHttpClient client, Request request) throws IOException {
    return op.bind(client.newCall(request)).execute();
  }

  private static Response executeAsset(Operation op, OkHttpClient client, Request request) throws IOException {
    Response response = execute(op, client, request);
    int code = response.code();
    if (code != 301 && code != 302 && code != 303 && code != 307 && code != 308) return response;
    String location = response.header("Location"); response.close();
    HttpUrl target = location == null ? null : HttpUrl.parse(location);
    if (target == null || !target.isHttps() || target.port() != 443 || !target.username().isEmpty()
        || !target.password().isEmpty() || target.fragment() != null
        || !("release-assets.githubusercontent.com".equals(target.host()) || "objects.githubusercontent.com".equals(target.host())))
      throw new IOException("asset redirect rejected");
    return execute(op, client, request.newBuilder().url(target).build()); // Only one hop, preserving Range.
  }

  /** A null result is the valid protocol v1 available:false sentinel. Invalid values throw. */
  private static Manifest parseManifest(JSONObject json) throws Exception {
    if (integer(json, "protocol", 1, 1) != 1 || !(json.opt("available") instanceof Boolean)) throw new IOException("manifest protocol");
    if (Boolean.FALSE.equals(json.opt("available"))) return null;
    String packageName = string(json, "packageName", 200);
    if (!PACKAGE_NAME.equals(packageName)) throw new IOException("manifest package");
    long code = integer(json, "versionCode", 1, MAX_SAFE_INTEGER);
    String name = string(json, "versionName", 80);
    if (!name.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,79}")) throw new IOException("manifest version name");
    long minApp = integer(json, "minAppVersionCode", 0, code);
    int minSdk = (int) integer(json, "minSdk", 1, Integer.MAX_VALUE);
    long size = integer(json, "apkSize", 1, MAX_APK_SIZE);
    String sha = digestField(json, "sha256");
    String certificate = json.has("certificateSha256") ? digestField(json, "certificateSha256") : null;
    String path = string(json, "downloadPath", 2048);
    String notes = string(json, "releaseNotes", 20000);
    String date = string(json, "publishedAt", 20);
    if (!date.matches("[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")) throw new IOException("manifest date");
    SimpleDateFormat utc = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.ROOT);
    utc.setTimeZone(TimeZone.getTimeZone("UTC")); utc.setLenient(false); utc.parse(date);
    return new Manifest(packageName, code, name, minApp, minSdk, size, sha, certificate, path, notes, date);
  }

  private static long integer(JSONObject json, String field, long min, long max) throws IOException {
    Object value = json.opt(field);
    if (!(value instanceof Integer || value instanceof Long)) throw new IOException("manifest integer");
    long number = ((Number) value).longValue();
    if (number < min || number > max) throw new IOException("manifest bounds");
    return number;
  }

  private static String string(JSONObject json, String field, int max) throws IOException {
    Object value = json.opt(field);
    if (!(value instanceof String) || ((String) value).length() > max) throw new IOException("manifest text");
    return (String) value;
  }

  private static String digestField(JSONObject json, String field) throws IOException {
    String value = string(json, field, 64);
    if (!value.matches("[0-9a-fA-F]{64}")) throw new IOException("manifest digest");
    return value.toLowerCase(Locale.ROOT);
  }

  private void validateApk(Operation op, File file, Manifest manifest) throws Exception {
    op.ensureActive();
    if (!file.isFile() || file.length() != manifest.apkSize)
      throw new UpdateException("更新包大小不一致，请重新检查更新", true);
    if (!manifest.sha256.equals(digest(op, file)))
      throw new UpdateException("更新包 SHA-256 校验失败，请重新检查更新", true);
    op.ensureActive();
    verifyArchive(file, manifest);
    op.ensureActive();
  }

  private void verifyArchive(File file, Manifest manifest) throws Exception {
    PackageManager pm = context.getPackageManager();
    int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
    PackageInfo archive = pm.getPackageArchiveInfo(file.getAbsolutePath(), flags);
    if (archive == null || !manifest.packageName.equals(archive.packageName) || !context.getPackageName().equals(archive.packageName))
      throw new UpdateException("更新包无法读取或包名不正确，请重新检查更新", true);
    PackageInfo installed = pm.getPackageInfo(context.getPackageName(), flags);
    long installedVersion = versionCode(installed), archiveVersion = versionCode(archive);
    if (installedVersion <= 0 || archiveVersion != manifest.versionCode || !manifest.versionName.equals(archive.versionName)
        || archiveVersion <= installedVersion || manifest.minAppVersionCode > installedVersion || manifest.minSdk > Build.VERSION.SDK_INT)
      throw new UpdateException("更新包版本不符合要求，请重新检查更新", true);
    Set<String> current = signatureDigests(installed), incoming = signatureDigests(archive);
    if (current.isEmpty() || !current.equals(incoming)) throw new UpdateException("更新包签名不一致，请重新检查更新", true);
    if (manifest.certificateSha256 != null && !incoming.contains(manifest.certificateSha256))
      throw new UpdateException("更新包证书指纹不一致，请重新检查更新", true);
  }

  private static Set<String> signatureDigests(PackageInfo info) throws Exception {
    Signature[] signatures = Build.VERSION.SDK_INT >= 28
        ? (info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners()) : info.signatures;
    Set<String> result = new HashSet<>();
    if (signatures != null) for (Signature signature : signatures)
      result.add(toHex(MessageDigest.getInstance("SHA-256").digest(signature.toByteArray())));
    return result;
  }

  private static long versionCode(PackageInfo info) { return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode; }

  private static String digest(Operation op, File file) throws Exception {
    MessageDigest sha256 = MessageDigest.getInstance("SHA-256");
    try (FileInputStream input = new FileInputStream(file)) {
      byte[] buffer = new byte[64 * 1024]; int n;
      while ((n = input.read(buffer)) != -1) { op.ensureActive(); sha256.update(buffer, 0, n); }
    }
    return toHex(sha256.digest());
  }

  private static String toHex(byte[] bytes) {
    StringBuilder out = new StringBuilder(bytes.length * 2);
    for (byte b : bytes) out.append(String.format(Locale.ROOT, "%02x", b & 0xff));
    return out.toString();
  }

  private static void requireSpace(File dir, long neededPayload) throws UpdateException {
    if (new StatFs(dir.getAbsolutePath()).getAvailableBytes() < neededPayload + FREE_SPACE_MARGIN)
      throw new UpdateException("存储空间不足");
  }

  private static void pruneOtherUpdates(File dir, File part, File apk) {
    File[] files = dir.listFiles();
    if (files == null) return;
    for (File file : files) {
      if (!file.equals(part) && !file.equals(apk) && file.getName().matches("qingshuo-[0-9a-f]{64}\\.(apk|part)")) file.delete();
    }
  }

  private static String readText(InputStream input, int max) throws IOException {
    ByteArrayOutputStream output = new ByteArrayOutputStream(); byte[] buffer = new byte[8192]; int n;
    while ((n = input.read(buffer)) != -1) { if (output.size() + n > max) throw new IOException("response too large"); output.write(buffer, 0, n); }
    return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(output.toByteArray())).toString();
  }

  private static final class ReleaseCandidate {
    final Version version; final String versionName; final HttpUrl manifestUrl, apkUrl;
    ReleaseCandidate(Version version, String versionName, HttpUrl manifestUrl, HttpUrl apkUrl) {
      this.version = version; this.versionName = versionName; this.manifestUrl = manifestUrl; this.apkUrl = apkUrl;
    }
  }

  private static final class Version implements Comparable<Version> {
    final int major, minor, patch;
    Version(int major, int minor, int patch) { this.major = major; this.minor = minor; this.patch = patch; }
    static Version parse(String tag) {
      if (!tag.matches("v(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)")) return null;
      String[] p = tag.substring(1).split("\\.");
      try { return new Version(Integer.parseInt(p[0]), Integer.parseInt(p[1]), Integer.parseInt(p[2])); }
      catch (NumberFormatException ignored) { return null; }
    }
    @Override public int compareTo(Version other) {
      int c = Integer.compare(major, other.major); if (c == 0) c = Integer.compare(minor, other.minor);
      return c != 0 ? c : Integer.compare(patch, other.patch);
    }
  }

  private static final class UpdateException extends Exception {
    final boolean recheck;
    UpdateException(String message) { this(message, false); }
    UpdateException(String message, boolean recheck) { super(message); this.recheck = recheck; }
  }
}
