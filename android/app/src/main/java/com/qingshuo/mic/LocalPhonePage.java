package com.qingshuo.mic;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** Session-local immutable HTML. No URL can fall through to the network. */
final class LocalPhonePage {
  static final String ORIGIN = "https://appassets.androidplatform.net";
  static final String URL = ORIGIN + "/";
  static final String CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; worker-src blob:; media-src blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  private final byte[] html;
  private volatile boolean active = true;
  LocalPhonePage(String verifiedHtml, String adapter, String epochJson, String originJson) {
    this(verifiedHtml, adapter, epochJson, originJson, "");
  }
  LocalPhonePage(String verifiedHtml, String adapter, String epochJson, String originJson,
                 String deviceModel, String androidVersion, String webViewVersion) {
    this(verifiedHtml, adapter, epochJson, originJson,
        "<script>window.__qingshuoAndroidDiagnosis = Object.freeze({\"deviceModel\":" + scriptString(deviceModel)
        + ",\"androidVersion\":" + scriptString(androidVersion) + ",\"webViewVersion\":" + scriptString(webViewVersion) + "});</script>");
  }
  private LocalPhonePage(String verifiedHtml, String adapter, String epochJson, String originJson, String diagnosisScript) {
    String prefix = "<meta http-equiv=\"Content-Security-Policy\" content=\"" + CSP
        + "\"><style>#serviceDetails,#pair,#install,#unpair{display:none!important}header{display:none!important}body{padding-top:8px!important;background:#f9f8f6}</style>" + diagnosisScript + "<script>"
        + adapter.replace("__EPOCH_JSON__", epochJson).replace("__ORIGIN_JSON__", originJson) + "</script>";
    int head = verifiedHtml.toLowerCase(java.util.Locale.ROOT).indexOf("<head>");
    if (head < 0) throw new IllegalArgumentException("Missing page head");
    String prepared = verifiedHtml.substring(0, head + 6) + prefix + verifiedHtml.substring(head + 6);
    html = prepared.getBytes(StandardCharsets.UTF_8);
  }
  private static String scriptString(String value) {
    if (value == null || value.trim().isEmpty()) return "null";
    StringBuilder out = new StringBuilder("\"");
    for (int i = 0; i < value.length(); i++) {
      char ch = value.charAt(i);
      // Serialize as a JS/JSON string without raw HTML delimiters or JS line terminators.
      if (ch == '"' || ch == '\\' || ch == '<' || ch == '>' || ch == '&' || ch < 0x20 || ch > 0x7e) {
        out.append("\\u");
        for (int shift = 12; shift >= 0; shift -= 4) out.append(Character.forDigit((ch >>> shift) & 15, 16));
      } else {
        out.append(ch);
      }
    }
    return out.append('"').toString();
  }
  boolean permits(String url, String method, boolean mainFrame) {
    return active && URL.equals(url) && "GET".equals(method) && mainFrame;
  }
  Reply intercept(String url, String method, boolean mainFrame) {
    if (!permits(url, method, mainFrame)) return new Reply(403, "Forbidden", "text/plain", new byte[0], false);
    return new Reply(200, "OK", "text/html", html, true);
  }
  void revoke() { active = false; }
  static final class Reply {
    final int status;
    final String reason, mime;
    final Map<String, String> headers;
    private final byte[] body;
    Reply(int status, String reason, String mime, byte[] body, boolean document) {
      this.status = status; this.reason = reason; this.mime = mime; this.body = body;
      Map<String, String> values = new LinkedHashMap<>();
      values.put("Cache-Control", "no-store");
      values.put("X-Content-Type-Options", "nosniff");
      if (document) {
        values.put("Content-Security-Policy", CSP);
        values.put("Content-Type", "text/html; charset=UTF-8");
      }
      headers = Collections.unmodifiableMap(values);
    }
    InputStream openBody() { return new ByteArrayInputStream(body); }
  }
}
