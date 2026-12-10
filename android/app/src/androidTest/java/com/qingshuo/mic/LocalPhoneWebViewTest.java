package com.qingshuo.mic;

import android.test.InstrumentationTestCase;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/** Must run on an actual Android WebView. Compilation alone is NOT a passing test. */
@SuppressWarnings("deprecation")
public final class LocalPhoneWebViewTest extends InstrumentationTestCase {
  private WebView web;
  private LocalPhonePage page;
  public void testExactHttpsDocumentLoadsInWebView() throws Exception {
    CountDownLatch js = new CountDownLatch(1);
    AtomicReference<String> probe = new AtomicReference<>(), failure = new AtomicReference<>();
    getInstrumentation().runOnMainSync(() -> {
      assertTrue(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER));
      web = new WebView(getInstrumentation().getTargetContext());
      web.getSettings().setJavaScriptEnabled(true);
      WebViewCompat.addWebMessageListener(web, "LoadProbe", Collections.singleton(LocalPhonePage.ORIGIN),
          (view, message, origin, mainFrame, reply) -> {
            if (mainFrame && "https".equals(origin.getScheme()) && "appassets.androidplatform.net".equals(origin.getHost())
                && (origin.getPort() == -1 || origin.getPort() == 443)) { probe.set(message.getData()); js.countDown(); }
          });
      String html = "<!doctype html><html><head></head><body>轻说<script>LoadProbe.postMessage(JSON.stringify({href:location.href,secure:isSecureContext,text:document.body.innerText}));</script></body></html>";
      page = new LocalPhonePage(html, "", "\"test\"", "\"https://192.168.20.42:9443\"");
      web.setWebViewClient(new LocalPhoneWebViewClient(page, new LocalPhoneWebViewClient.Events() {
        public void loaded(WebView view) { }
        public void failed(WebView view, String detail) { failure.set(detail); js.countDown(); }
      }));
      web.loadUrl(LocalPhonePage.URL);
    });
    assertTrue("WebView did not execute intercepted HTML", js.await(20, TimeUnit.SECONDS));
    assertNull(failure.get()); assertNotNull(probe.get());
    JSONObject result = new JSONObject(probe.get());
    assertEquals(LocalPhonePage.URL, result.getString("href"));
    assertTrue(result.getBoolean("secure")); assertTrue(result.getString("text").contains("轻说"));
  }
  public void testMainDocumentHttpFailureIsReported() throws Exception {
    CountDownLatch failed = new CountDownLatch(1);
    AtomicReference<String> error = new AtomicReference<>();
    getInstrumentation().runOnMainSync(() -> {
      web = new WebView(getInstrumentation().getTargetContext());
      page = new LocalPhonePage("<html><head></head></html>", "", "\"test\"", "\"https://192.168.20.42:9443\"");
      page.revoke();
      web.setWebViewClient(new LocalPhoneWebViewClient(page, new LocalPhoneWebViewClient.Events() {
        public void loaded(WebView view) { }
        public void failed(WebView view, String detail) { error.set(detail); failed.countDown(); }
      }));
      web.loadUrl(LocalPhonePage.URL);
    });
    assertTrue("Main document HTTP denial not reported", failed.await(20, TimeUnit.SECONDS));
    assertEquals("HTTP 403", error.get());
  }
  @Override protected void tearDown() throws Exception {
    getInstrumentation().runOnMainSync(() -> { if (page != null) page.revoke(); if (web != null) web.destroy(); });
    super.tearDown();
  }
}
