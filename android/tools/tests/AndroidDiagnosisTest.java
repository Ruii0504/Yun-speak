package com.qingshuo.mic;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

/** JDK-only fixture: compile with LocalPhonePage.java, then run com.qingshuo.mic.AndroidDiagnosisTest. */
public final class AndroidDiagnosisTest {
  private static final String HTML = "<html><head><script>window.pageReady = true;</script></head><body></body></html>";
  private static final String ADAPTER = "window.adapterReady = [__EPOCH_JSON__, __ORIGIN_JSON__];";
  private static final String EPOCH = "\"session\"", ORIGIN = "\"https://192.168.20.42:9443\"";
  private static final String ASSIGNMENT = "window.__qingshuoAndroidDiagnosis = Object.freeze(";
  private static int checks;

  private static void check(boolean ok, String label) {
    if (!ok) throw new AssertionError(label);
    checks++;
  }

  private static String body(LocalPhonePage.Reply reply) throws IOException {
    try (var stream = reply.openBody()) {
      return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
    }
  }

  private static LocalPhonePage page(String model, String release, String webView) {
    return new LocalPhonePage(HTML, ADAPTER, EPOCH, ORIGIN, model, release, webView);
  }

  private static void denied(LocalPhonePage page, String url, String method, boolean mainFrame) throws IOException {
    var reply = page.intercept(url, method, mainFrame);
    check(reply.status == 403 && body(reply).isEmpty(), "blocked response exposes no metadata: " + url + " " + method);
  }

  public static void main(String[] args) throws IOException {
    var page = page("Fixture Phone", "15", "123.0.0.0");
    var response = page.intercept(LocalPhonePage.URL, "GET", true);
    String html = body(response);
    check(response.status == 200, "only local main GET serves the fixture");
    check(LocalPhonePage.CSP.equals(response.headers.get("Content-Security-Policy")), "CSP header unchanged");
    int csp = html.indexOf("<meta http-equiv=\"Content-Security-Policy\" content=\"" + LocalPhonePage.CSP + "\">");
    int diagnosis = html.indexOf(ASSIGNMENT);
    int adapter = html.indexOf("window.adapterReady");
    check(csp >= 0 && csp < diagnosis && diagnosis < adapter && adapter < html.indexOf("window.pageReady"),
        "CSP precedes metadata, which precedes adapter and page scripts");
    check(html.contains(ASSIGNMENT + "{\"deviceModel\":\"Fixture Phone\",\"androidVersion\":\"15\","
        + "\"webViewVersion\":\"123.0.0.0\"});</script>"), "exact frozen object and three allowlisted fields only");
    check(html.indexOf(ASSIGNMENT, diagnosis + 1) < 0, "exactly one diagnostic assignment");
    check(html.contains("window.adapterReady = [" + EPOCH + ", " + ORIGIN + "];"), "bridge substitution unchanged");

    String missing = body(page(null, " \t", "").intercept(LocalPhonePage.URL, "GET", true));
    check(missing.contains(ASSIGNMENT + "{\"deviceModel\":null,\"androidVersion\":null,\"webViewVersion\":null});"),
        "null and blank metadata serialize as null");
    String legacy = body(new LocalPhonePage(HTML, ADAPTER, EPOCH, ORIGIN).intercept(LocalPhonePage.URL, "GET", true));
    int scriptStart = html.lastIndexOf("<script>", diagnosis);
    int scriptEnd = html.indexOf("</script>", diagnosis) + "</script>".length();
    check(legacy.equals(html.substring(0, scriptStart) + html.substring(scriptEnd)), "legacy constructor unchanged; no metadata");

    String hostile = "</ScRiPt><script>throw 1</script><!--&\"\\\n\r\t" + (char) 0 + (char) 0x2028 + (char) 0x2029
        + (char) 0x8363 + new String(Character.toChars(0x1f600)) + "__EPOCH_JSON__";
    String escaped = "\\u003c/ScRiPt\\u003e\\u003cscript\\u003ethrow 1\\u003c/script\\u003e\\u003c!--\\u0026"
        + "\\u0022\\u005c\\u000a\\u000d\\u0009\\u0000\\u2028\\u2029\\u8363\\ud83d\\ude00__EPOCH_JSON__";
    String safe = body(page(hostile, hostile, hostile).intercept(LocalPhonePage.URL, "GET", true));
    check(safe.contains(ASSIGNMENT + "{\"deviceModel\":\"" + escaped + "\",\"androidVersion\":\"" + escaped
        + "\",\"webViewVersion\":\"" + escaped + "\"});</script>"), "all fields escaped in HTML script context");
    check(!safe.contains("</ScRiPt>") && !safe.contains("<script>throw 1"), "metadata cannot create or end a script element");

    denied(page, "https://example.com/", "GET", true);
    denied(page, LocalPhonePage.URL + "?other=1", "GET", true);
    denied(page, LocalPhonePage.URL, "POST", true);
    denied(page, LocalPhonePage.URL, "GET", false);
    page.revoke();
    denied(page, LocalPhonePage.URL, "GET", true);
    System.out.println("PASS " + checks + " Android LAN diagnostic injection checks (host JVM only)");
  }
}
