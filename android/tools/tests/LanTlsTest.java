package com.qingshuo.mic;

import java.io.FileInputStream;
import java.net.InetAddress;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.HexFormat;
import java.util.concurrent.atomic.AtomicReference;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;

/** Real loopback TLS handshake with the same production DER pin verifier. No device or LAN acceptance. */
public final class LanTlsTest {
  private static SSLContext server;
  private static void handshake(String pin, boolean accept) throws Exception {
    try (SSLServerSocket listener = (SSLServerSocket) server.getServerSocketFactory().createServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
      AtomicReference<Throwable> unexpected = new AtomicReference<>();
      Thread thread = new Thread(() -> {
        try (SSLSocket socket = (SSLSocket) listener.accept()) {
          socket.setSoTimeout(5000); socket.startHandshake(); socket.getOutputStream().write(42);
        } catch (Exception e) { if (accept) unexpected.set(e); }
      });
      thread.start();
      SSLContext client = SSLContext.getInstance("TLS"); client.init(null, new TrustManager[]{new LanTrustManager(pin)}, null);
      boolean success = false;
      try (SSLSocket socket = (SSLSocket) client.getSocketFactory().createSocket(InetAddress.getLoopbackAddress(), listener.getLocalPort())) {
        socket.setSoTimeout(5000); socket.startHandshake(); success = socket.getInputStream().read() == 42;
      } catch (javax.net.ssl.SSLException expected) { if (accept) throw expected; }
      thread.join(6000);
      if (thread.isAlive() || unexpected.get() != null || success != accept) throw new AssertionError("TLS pin result", unexpected.get());
    }
  }
  public static void main(String[] args) throws Exception {
    KeyStore keys = KeyStore.getInstance("PKCS12");
    try (FileInputStream input = new FileInputStream(args[0])) { keys.load(input, "test-fixture-only".toCharArray()); }
    KeyManagerFactory factory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()); factory.init(keys, "test-fixture-only".toCharArray());
    server = SSLContext.getInstance("TLS"); server.init(factory.getKeyManagers(), null, null);
    X509Certificate cert = (X509Certificate) keys.getCertificate("fixture");
    String pin = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(cert.getEncoded()));
    handshake(pin, true); handshake("00".repeat(32), false);
    System.out.println("PASS real loopback TLS: self-signed DER pin accepted, wrong pin rejected. Not an Android/LAN/device test.");
  }
}
