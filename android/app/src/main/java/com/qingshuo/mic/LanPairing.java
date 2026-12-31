package com.qingshuo.mic;

import java.net.URI;
import java.util.Locale;

/** Strict QR wire format. No DNS, implicit port, aliases, escaped fields or extra parameters. */
public final class LanPairing {
  public final String host, token, fingerprint, origin;
  public final int port;
  private LanPairing(String host, int port, String token, String fingerprint) {
    this.host = host; this.port = port; this.token = token; this.fingerprint = fingerprint;
    origin = "https://" + host + ":" + port;
  }
  public static LanPairing parse(String value) {
    try {
      if (value == null || value.length() > 300 || !value.equals(value.trim())) throw new IllegalArgumentException();
      URI u = new URI(value);
      if (!"https".equals(u.getScheme()) || u.getRawUserInfo() != null || !"/".equals(u.getRawPath())
          || u.getPort() < 1 || u.getPort() > 65535 || u.getHost() == null
          || !u.getRawAuthority().equals(u.getHost() + ":" + u.getPort())
          || u.getRawQuery() == null || !u.getRawQuery().matches("t=[0-9a-fA-F]{32}")
          || u.getRawFragment() == null || !u.getRawFragment().matches("fp=[0-9a-fA-F]{64}")) throw new IllegalArgumentException();
      if (!isPrivate(u.getHost()) && !isLoopbackHost(u.getHost())) throw new IllegalArgumentException();
      return new LanPairing(u.getHost(), u.getPort(), u.getRawQuery().substring(2),
          u.getRawFragment().substring(3).toLowerCase(Locale.ROOT));
    } catch (Exception e) { throw new IllegalArgumentException("请使用电脑显示的完整局域网配对链接（含 t 和 fp），HTTPS 私网 IPv4 及明确端口。", e); }
  }
  static long ipv4(String value) {
    String[] parts = value.split("\\.", -1);
    if (parts.length != 4) throw new IllegalArgumentException();
    long result = 0;
    for (String part : parts) {
      if (!part.matches("0|[1-9][0-9]{0,2}")) throw new IllegalArgumentException();
      int n = Integer.parseInt(part); if (n > 255) throw new IllegalArgumentException();
      result = (result << 8) | n;
    }
    return result;
  }
  static boolean isLoopbackHost(String host) { return "127.0.0.1".equals(host); }
  public boolean isLoopback() { return isLoopbackHost(host); }
  static boolean isPrivate(String host) { return isPrivate(ipv4(host)); }
  static boolean isPrivate(long ip) {
    return (ip >>> 24) == 10 || (ip >>> 20) == 0xac1 || (ip >>> 16) == 0xc0a8;
  }
  static boolean sameSubnet(String local, int prefix, String remote) {
    if (prefix < 1 || prefix > 32) return false;
    long a = ipv4(local), b = ipv4(remote), mask = (0xffffffffL << (32 - prefix)) & 0xffffffffL;
    if (!isPrivate(a) || !isPrivate(b) || a == b || (a & mask) != (b & mask)) return false;
    long hostBits = b & (~mask & 0xffffffffL);
    return prefix > 30 || (hostBits != 0 && hostBits != (~mask & 0xffffffffL));
  }
  public String pageUrl() { return origin + "/?t=" + token; }
  public String savedUrl() { return pageUrl() + "#fp=" + fingerprint; }
  public String socketUrl() { return "wss://" + host + ":" + port + "/ws?t=" + token; }
  public String androidUpdateManifestUrl() { return origin + "/android-update/manifest.json?t=" + token; }
  public String androidUpdateApkUrl() { return origin + "/android-update/qingshuo-mic.apk?t=" + token; }
  public boolean permitsSocket(String value) {
    // URI equality also admits the default TLS port spelling; the authority still has to match.
    try {
      URI u = new URI(value);
      int p = u.getPort() == -1 ? 443 : u.getPort();
      return "wss".equals(u.getScheme()) && host.equals(u.getHost()) && port == p
          && u.getRawUserInfo() == null && "/ws".equals(u.getRawPath())
          && ("t=" + token).equals(u.getRawQuery()) && u.getRawFragment() == null
          && (u.getRawAuthority().equals(host + ":" + port) || (port == 443 && u.getRawAuthority().equals(host)));
    } catch (Exception e) { return false; }
  }
}
