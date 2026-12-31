package com.qingshuo.mic;

import java.io.FileInputStream;
import java.security.MessageDigest;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.HexFormat;
import java.util.concurrent.atomic.AtomicInteger;

/** Runs with project JDK; no Android stubs, network, emulators or real microphone. */
public final class LanSecurityTest {
  private static int checks;
  private static void check(boolean value) { checks++; if (!value) throw new AssertionError("Check " + checks); }
  private static void reject(String input) {
    try { LanPairing.parse(input); throw new AssertionError("Accepted " + input); }
    catch (IllegalArgumentException expected) { checks++; }
  }
  public static void main(String[] args) throws Exception {
    String token = "0123456789abcdef0123456789abcdef", fp = "ab".repeat(32);
    String valid = "https://192.168.1.5:8443/?t=" + token + "#fp=" + fp;
    LanPairing p = LanPairing.parse(valid);
    check(p.savedUrl().equals(valid)); check(p.pageUrl().equals(valid.substring(0, valid.indexOf('#'))));
    check(p.permitsSocket("wss://192.168.1.5:8443/ws?t=" + token));
    for (String host : new String[]{"10.20.30.40", "172.16.0.1", "172.31.255.254", "192.168.0.1"})
      check(LanPairing.parse(valid.replace("192.168.1.5", host)).host.equals(host));
    String usb = "https://127.0.0.1:43117/?t=" + token + "#fp=" + fp;
    LanPairing loopback = LanPairing.parse(usb);
    check(loopback.isLoopback() && !LanPairing.isPrivate(loopback.host));
    check(!p.isLoopback() && LanPairing.isPrivate(p.host));
    check(!LanPairing.sameSubnet("127.0.0.2", 24, loopback.host));
    check(loopback.savedUrl().equals(usb));
    check(loopback.permitsSocket("wss://127.0.0.1:43117/ws?t=" + token));
    reject(usb.replace(":43117", ""));
    reject(usb.replace("?t=" + token, ""));
    reject(usb.substring(0, usb.indexOf('#')));
    for (String host : new String[]{"8.8.8.8", "127.0.0.2", "0.0.0.0", "169.254.1.2", "172.15.0.1", "172.32.0.1", "192.169.1.1", "192.168.001.5", "192.168.1.256", "localhost", "2130706433", "[::1]", "192.168.1.5.example.com"})
      reject(valid.replace("192.168.1.5", host));
    for (String value : new String[]{valid.replace("https:", "http:"), valid.replace(":8443", ""), valid.replace(":8443", ":0"), valid.replace(":8443", ":65536"),
        valid.replace("/?", "/app?"), valid.replace("/?", "?"), valid.replace("/?", "/%2f?"), valid.replace("192.168", "user:password@192.168"),
        valid.replace("?t=", "?x=1&t="), valid.replace("#fp=", "&other=1#fp="), valid.replace("#fp=", "#x="), valid.substring(0, valid.indexOf('#')),
        valid.replace(fp, "a".repeat(63)), valid.replace(token, "a".repeat(31)), valid.replace(token, "g".repeat(32)), valid.replace("?t=", "?t=%30"), " " + valid, valid + "\n"}) reject(value);
    check(!p.permitsSocket("wss://192.168.1.6:8443/ws?t=" + token));
    check(!p.permitsSocket("wss://192.168.1.5:8444/ws?t=" + token));
    check(!p.permitsSocket("wss://192.168.1.5:8443/ws?t=" + "f".repeat(32)));
    check(!p.permitsSocket("wss://192.168.1.5:8443/ws?t=" + token + "&x=1"));
    check(!p.permitsSocket("wss://user@192.168.1.5:8443/ws?t=" + token));
    check(!p.permitsSocket("ws://192.168.1.5:8443/ws?t=" + token));
    check(LanPairing.sameSubnet("192.168.1.23", 24, "192.168.1.5"));
    check(!LanPairing.sameSubnet("192.168.2.23", 24, "192.168.1.5"));
    check(!LanPairing.sameSubnet("192.168.1.23", 24, "192.168.1.0"));
    check(!LanPairing.sameSubnet("192.168.1.23", 24, "192.168.1.255"));
    check(!LanPairing.sameSubnet("192.168.1.23", 24, "192.168.1.23"));
    check(!LanPairing.sameSubnet("192.168.1.23", 0, "192.168.1.5"));
    check(!LanPairing.sameSubnet("8.8.8.8", 24, "8.8.8.9"));
    try (FileInputStream in = new FileInputStream(args[0])) {
      X509Certificate cert = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(in);
      String pin = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(cert.getEncoded()));
      new LanTrustManager(pin).checkServerTrusted(new X509Certificate[]{cert}, "RSA"); checks++;
      try { new LanTrustManager("00".repeat(32)).checkServerTrusted(new X509Certificate[]{cert}, "RSA"); throw new AssertionError("Bad pin"); }
      catch (java.security.cert.CertificateException expected) { checks++; }
      try { new LanTrustManager(pin).checkServerTrusted(new X509Certificate[0], "RSA"); throw new AssertionError("Empty chain"); }
      catch (java.security.cert.CertificateException expected) { checks++; }
      try { new LanTrustManager(pin).checkClientTrusted(new X509Certificate[]{cert}, "RSA"); throw new AssertionError("Client trust"); }
      catch (java.security.cert.CertificateException expected) { checks++; }
    }
    System.out.println("PASS " + checks + " parser/subnet/certificate security checks; no Android device or microphone used.");
  }
}
