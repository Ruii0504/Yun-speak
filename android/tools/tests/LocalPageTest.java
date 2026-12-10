package com.qingshuo.mic;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/** Host JVM regression against the production response policy. NOT an Android runtime test. */
public final class LocalPageTest {
  private static int checks;
  private static void check(boolean condition, String name) { if (!condition) throw new AssertionError(name); checks++; }
  public static void main(String[] args) throws Exception {
    String source = Files.readString(Path.of(args[0]));
    String adapter = Files.readString(Path.of(args[1]));
    LocalPhonePage page = new LocalPhonePage(source, adapter, "\"local-page-test\"", "\"https://192.168.20.42:9443\"");
    LocalPhonePage.Reply good = page.intercept(LocalPhonePage.URL, "GET", true);
    check(good.status == 200, "exact main GET served");
    check("text/html".equals(good.mime), "HTML content type");
    check("no-store".equals(good.headers.get("Cache-Control")), "no session caching");
    check(LocalPhonePage.CSP.equals(good.headers.get("Content-Security-Policy")), "HTTP CSP header");
    String rendered = new String(good.openBody().readAllBytes(), StandardCharsets.UTF_8);
    check(rendered.contains("QingshuoLanTransport"), "production transport injected");
    check(rendered.contains("const epoch = \"local-page-test\""), "epoch substituted");
    check(!rendered.contains("__EPOCH_JSON__") && !rendered.contains("__ORIGIN_JSON__"), "no bridge placeholders");
    check(rendered.indexOf("QingshuoLanTransport") < rendered.indexOf("const BASE"), "bridge precedes shared page JS");
    check(rendered.contains("轻说"), "UTF8 preserved");
    check(rendered.equals(new String(good.openBody().readAllBytes(), StandardCharsets.UTF_8)), "fresh response stream");
    for (String url : new String[]{"data:text/html;base64,", "https://example.com/", LocalPhonePage.ORIGIN,
        LocalPhonePage.URL + "?t=abc", LocalPhonePage.URL + "#x", LocalPhonePage.URL + "other",
        "http://appassets.androidplatform.net/", "https://appassets.androidplatform.net:443/",
        "https://user@appassets.androidplatform.net/", "https://appassets.androidplatform.net.evil/"})
      check(page.intercept(url, "GET", true).status == 403, "deny " + url);
    check(page.intercept(LocalPhonePage.URL, "POST", true).status == 403, "deny POST");
    check(page.intercept(LocalPhonePage.URL, "GET", false).status == 403, "deny iframe/subresource document");
    check(page.intercept(LocalPhonePage.URL, "HEAD", true).status == 403, "deny HEAD");
    StringBuilder headers = new StringBuilder();
    for (var e : good.headers.entrySet()) {
      if (headers.length() > 0) headers.append(',');
      headers.append('"').append(e.getKey()).append("\":\"").append(e.getValue()).append('"');
    }
    String json = "{\"status\":" + good.status + ",\"headers\":{" + headers
        + "},\"bodyBase64\":\"" + Base64.getEncoder().encodeToString(good.openBody().readAllBytes()) + "\"}";
    Files.writeString(Path.of(args[2]), json, StandardCharsets.UTF_8);
    page.revoke();
    check(page.intercept(LocalPhonePage.URL, "GET", true).status == 403, "revoked session denied");
    check(!page.permits(LocalPhonePage.URL, "GET", true), "navigation revoked");
    System.out.println("PASS " + checks + " production local-page response checks; generated actual response fixture. Host JVM only, not Android/WebView.");
  }
}
