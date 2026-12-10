package com.qingshuo.mic;

import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import javax.net.ssl.X509TrustManager;

/** Leaf DER SHA-256 trust anchor explicitly conveyed by the local QR, scoped to one client. */
final class LanTrustManager implements X509TrustManager {
  private final byte[] expected = new byte[32];
  LanTrustManager(String fingerprint) {
    if (fingerprint == null || !fingerprint.matches("[0-9a-fA-F]{64}")) throw new IllegalArgumentException("Invalid fingerprint");
    for (int i = 0; i < 32; i++) expected[i] = (byte) Integer.parseInt(fingerprint.substring(i * 2, i * 2 + 2), 16);
  }
  @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
  @Override public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException { throw new CertificateException("Client certificates unsupported"); }
  @Override public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
    if (chain == null || chain.length == 0 || auth == null || auth.isEmpty()) throw new CertificateException("Missing server certificate");
    chain[0].checkValidity();
    try {
      if (!MessageDigest.isEqual(expected, MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded())))
        throw new CertificateException("QR certificate fingerprint mismatch");
    } catch (CertificateException e) { throw e; }
    catch (Exception e) { throw new CertificateException("Certificate check failed", e); }
  }
}
