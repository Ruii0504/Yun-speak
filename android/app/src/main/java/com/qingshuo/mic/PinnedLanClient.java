package com.qingshuo.mic;

import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import java.net.Inet4Address;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;

/** Per-pair/per-network client. The QR DER leaf pin is the sole trust anchor, never a global override. */
final class PinnedLanClient implements AutoCloseable {
  static final int HTML_LIMIT = 2 * 1024 * 1024;
  final LanPairing pairing;
  final Network network;
  final OkHttpClient http;

  static boolean matches(ConnectivityManager cm, Network network, LanPairing pair) {
    NetworkCapabilities caps = cm.getNetworkCapabilities(network);
    LinkProperties props = cm.getLinkProperties(network);
    if (caps == null || props == null || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
        || !(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) return false;
    for (LinkAddress a : props.getLinkAddresses()) {
      if (a.getAddress() instanceof Inet4Address
          && LanPairing.sameSubnet(a.getAddress().getHostAddress(), a.getPrefixLength(), pair.host)) return true;
    }
    return false;
  }
  static Network findNetwork(ConnectivityManager cm, LanPairing pair) {
    if (pair.isLoopback()) return null;
    for (Network network : cm.getAllNetworks()) if (matches(cm, network, pair)) return network;
    throw new IllegalArgumentException("电脑地址不在当前 Wi-Fi / 有线网络的实际私网网段，请连接同一局域网后重新扫码。");
  }
  PinnedLanClient(LanPairing pairing, Network network) throws Exception {
    this.pairing = pairing; this.network = network;
    X509TrustManager trust = trustManager(pairing.fingerprint);
    SSLContext context = SSLContext.getInstance("TLS");
    context.init(null, new TrustManager[]{trust}, new SecureRandom());
    OkHttpClient.Builder builder = new OkHttpClient.Builder();
    if (network != null) builder.socketFactory(network.getSocketFactory());
    http = builder
        .sslSocketFactory(context.getSocketFactory(), trust)
        // The exact QR IP + port is separately checked for every HTTP and WS operation.
        .hostnameVerifier((hostname, session) -> pairing.host.equals(hostname))
        .proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
        .connectTimeout(8, TimeUnit.SECONDS).readTimeout(12, TimeUnit.SECONDS)
        .writeTimeout(8, TimeUnit.SECONDS).callTimeout(18, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false).build();
  }
  static X509TrustManager trustManager(String fingerprint) {
    return new LanTrustManager(fingerprint);
  }
  String fetchPage() throws Exception {
    Request request = new Request.Builder().url(pairing.pageUrl())
        .header("Host", pairing.host + ":" + pairing.port).header("Accept", "text/html").build();
    try (Response response = http.newCall(request).execute()) {
      if (response.code() != 200) throw new IllegalArgumentException("电脑拒绝配对或页面不可用，请确认电脑在线并重新扫码。");
      ResponseBody body = response.body();
      if (body == null || body.contentType() == null || !body.contentType().type().equals("text")
          || !body.contentType().subtype().equals("html") || body.contentLength() > HTML_LIMIT) throw new IllegalArgumentException("电脑返回的手机页面无效。");
      ByteArrayOutputStream bytes = new ByteArrayOutputStream();
      try (InputStream input = body.byteStream()) {
        byte[] buffer = new byte[8192]; int n;
        while ((n = input.read(buffer)) != -1) {
          if (bytes.size() + n > HTML_LIMIT) throw new IllegalArgumentException("手机页面超过大小限制。");
          bytes.write(buffer, 0, n);
        }
      }
      String html = new String(bytes.toByteArray(), StandardCharsets.UTF_8);
      if (!html.contains("QingshuoLanTransport") || !html.contains("lanEndpoint"))
        throw new IllegalArgumentException("电脑版本尚不支持 Android 局域网传输，请更新电脑端后重试。");
      return html;
    }
  }
  OkHttpClient updateClient() {
    return http.newBuilder().connectTimeout(12, TimeUnit.SECONDS).readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(12, TimeUnit.SECONDS).callTimeout(120, TimeUnit.SECONDS).build();
  }
  @Override public void close() { dispose(); }
  void dispose() { http.dispatcher().cancelAll(); http.connectionPool().evictAll(); http.dispatcher().executorService().shutdown(); }
}
