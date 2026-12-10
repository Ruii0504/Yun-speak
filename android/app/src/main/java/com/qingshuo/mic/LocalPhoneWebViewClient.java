package com.qingshuo.mic;

import android.graphics.Bitmap;
import android.net.http.SslError;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Exact main-document interception; every other HTTP request receives a local denial. */
final class LocalPhoneWebViewClient extends WebViewClient {
  interface Events {
    void loaded(WebView view);
    void failed(WebView view, String detail);
  }
  private final LocalPhonePage page;
  private final Events events;
  LocalPhoneWebViewClient(LocalPhonePage page, Events events) { this.page = page; this.events = events; }
  @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
    if (page.permits(request.getUrl().toString(), request.getMethod(), request.isForMainFrame())) return false;
    if (request.isForMainFrame()) events.failed(view, "页面试图跳转到未授权地址");
    return true;
  }
  @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
    LocalPhonePage.Reply reply = page.intercept(request.getUrl().toString(), request.getMethod(), request.isForMainFrame());
    return new WebResourceResponse(reply.mime, "UTF-8", reply.status, reply.reason, reply.headers, reply.openBody());
  }
  @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
    if (!LocalPhonePage.URL.equals(url)) events.failed(view, "页面地址不受信任");
  }
  @Override public void onPageFinished(WebView view, String url) {
    if (LocalPhonePage.URL.equals(url)) events.loaded(view);
  }
  @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
    if (request.isForMainFrame()) events.failed(view, "WebView 错误 " + error.getErrorCode());
  }
  @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
    if (request.isForMainFrame()) events.failed(view, "HTTP " + response.getStatusCode());
  }
  @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
    handler.cancel(); events.failed(view, "页面证书错误");
  }
}
