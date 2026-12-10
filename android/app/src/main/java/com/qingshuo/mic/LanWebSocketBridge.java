package com.qingshuo.mic;

import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import androidx.webkit.JavaScriptReplyProxy;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.json.JSONObject;

/** One page generation, one socket at a time. All mutable state belongs to the UI thread. */
final class LanWebSocketBridge {
  private static final int MESSAGE_LIMIT = 64 * 1024, QUEUE_LIMIT = 1024 * 1024;
  private final Handler ui = new Handler(Looper.getMainLooper());
  private final AtomicInteger queuedEvents = new AtomicInteger(), queuedBytes = new AtomicInteger();
  private final PinnedLanClient client;
  private final String epoch;
  private final Consumer<String> status;
  private WebSocket socket;
  private JavaScriptReplyProxy reply;
  private long socketId, captureId, lastSequence;
  private boolean disposed;

  LanWebSocketBridge(PinnedLanClient client, String epoch, Consumer<String> status) {
    this.client = client; this.epoch = epoch; this.status = status;
  }
  private static JSONObject event(String type, long id) {
    JSONObject o = new JSONObject();
    try { o.put("type", type).put("id", id); } catch (Exception impossible) { throw new AssertionError(impossible); }
    return o;
  }
  private void emit(JSONObject event) {
    if (disposed || reply == null || !androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.WEB_MESSAGE_LISTENER)) return;
    try { event.put("epoch", epoch); reply.postMessage(event.toString()); } catch (Exception ignored) { dispose(); }
  }
  void handle(String raw, JavaScriptReplyProxy reply) {
    if (disposed || raw == null || raw.length() > 512 * 1024) return;
    try {
      JSONObject m = new JSONObject(raw);
      if (!epoch.equals(m.getString("epoch"))) return;
      long id = m.getLong("id");
      if (id < 1 || id > 2147483647L) return;
      String op = m.getString("op");
      if ("open".equals(op)) {
        if (id <= socketId) return;
        closeCurrent(1000, "replace");
        this.reply = reply; socketId = id; lastSequence = 0;
        if (!client.pairing.permitsSocket(m.getString("url"))) { fail("电脑连接地址不匹配，请重新配对。"); return; }
        status.accept("正在连接已配对电脑…");
        Request request = new Request.Builder().url(client.pairing.socketUrl())
            .header("Host", client.pairing.host + ":" + client.pairing.port)
            .header("Origin", client.pairing.origin).build();
        socket = client.http.newWebSocket(request, listener(id));
      } else if (id == socketId && socket != null) {
        if ("send".equals(op)) {
          long seq = m.getLong("seq");
          if (seq != lastSequence + 1) throw new IllegalArgumentException("sequence");
          lastSequence = seq;
          String data = m.getString("data");
          boolean binary = m.optBoolean("binary");
          byte[] bytes = binary ? Base64.decode(data, Base64.NO_WRAP) : data.getBytes(StandardCharsets.UTF_8);
          if (bytes.length > MESSAGE_LIMIT || socket.queueSize() + bytes.length > QUEUE_LIMIT) throw new IllegalArgumentException("backpressure");
          boolean sent = binary ? socket.send(ByteString.of(bytes)) : socket.send(data);
          if (!sent) throw new IllegalArgumentException("closed");
          if (!binary) trackCapture(data);
          emit(event("ack", id).put("seq", seq).put("buffered", socket.queueSize()));
        } else if ("poll".equals(op)) emit(event("buffered", id).put("buffered", socket.queueSize()));
        else if ("close".equals(op)) {
          int code = m.optInt("code", 1000);
          if (code != 1000 && (code < 3000 || code > 4999)) throw new IllegalArgumentException("close code");
          String reason = m.optString("reason");
          if (reason.getBytes(StandardCharsets.UTF_8).length > 123) throw new IllegalArgumentException("close reason");
          closeCurrent(code, reason);
          emit(event("close", id).put("code", code).put("reason", reason).put("clean", true));
        }
      }
    } catch (Exception ignored) { fail("连接消息无效或发送队列已满，请重试连接。"); }
  }
  private void trackCapture(String text) {
    try {
      JSONObject m = new JSONObject(text); String type = m.optString("type");
      if ("start".equals(type)) captureId = m.optLong("id", 0);
      else if (("stop".equals(type) || "cancel".equals(type)) && m.optLong("id") == captureId) captureId = 0;
    } catch (Exception ignored) { /* Other protocol text is passed through unchanged. */ }
  }
  private void fail(String message) {
    closeCurrent(1000, "interrupted"); status.accept(message);
    try {
      emit(event("error", socketId));
      emit(event("close", socketId).put("code", 1006).put("reason", message).put("clean", false));
    } catch (Exception impossible) { throw new AssertionError(impossible); }
  }
  private void post(WebSocket source, long id, int bytes, Runnable deliver) {
    int count = queuedEvents.incrementAndGet();
    int total = queuedBytes.addAndGet(bytes);
    if (count > 256 || total > QUEUE_LIMIT) {
      source.cancel();
      ui.post(() -> { if (!disposed && socket == source && socketId == id) fail("电脑消息过多，连接已取消。"); });
      queuedEvents.decrementAndGet(); queuedBytes.addAndGet(-bytes);
      return;
    }
    ui.post(() -> {
      try { if (!disposed && socketId == id && socket == source) deliver.run(); }
      finally { queuedEvents.decrementAndGet(); queuedBytes.addAndGet(-bytes); }
    });
  }
  private WebSocketListener listener(long id) {
    return new WebSocketListener() {
      @Override public void onOpen(WebSocket ws, Response response) {
        post(ws, id, 0, () -> { status.accept("已连接 " + client.pairing.host); emit(event("open", id)); });
      }
      @Override public void onMessage(WebSocket ws, String text) {
        int size = text.getBytes(StandardCharsets.UTF_8).length;
        if (size > MESSAGE_LIMIT) { ws.cancel(); return; }
        post(ws, id, size, () -> {
          try { emit(event("message", id).put("data", text).put("binary", false)); }
          catch (Exception impossible) { throw new AssertionError(impossible); }
        });
      }
      @Override public void onMessage(WebSocket ws, ByteString bytes) {
        if (bytes.size() > MESSAGE_LIMIT) { ws.cancel(); return; }
        post(ws, id, bytes.size(), () -> {
          try { emit(event("message", id).put("data", bytes.base64()).put("binary", true)); }
          catch (Exception impossible) { throw new AssertionError(impossible); }
        });
      }
      @Override public void onClosing(WebSocket ws, int code, String reason) { ws.close(code, reason); }
      @Override public void onClosed(WebSocket ws, int code, String reason) {
        post(ws, id, 0, () -> {
          socket = null; captureId = 0; status.accept("连接已断开，可重试或换电脑");
          try { emit(event("close", id).put("code", code).put("reason", reason).put("clean", true)); }
          catch (Exception impossible) { throw new AssertionError(impossible); }
        });
      }
      @Override public void onFailure(WebSocket ws, Throwable failure, Response response) {
        post(ws, id, 0, () -> fail("连接失败：检查同一 Wi-Fi、电脑在线与配对是否过期；证书变化需重新扫码。"));
      }
    };
  }
  private void closeCurrent(int code, String reason) {
    WebSocket old = socket; socket = null;
    if (old != null) {
      if (captureId != 0) {
        try { old.send(new JSONObject().put("type", "cancel").put("id", captureId).toString()); }
        catch (Exception ignored) { /* Closing the socket also ends the desktop capture. */ }
      }
      old.close(code, reason);
      ui.postDelayed(old::cancel, 1000);
    }
    captureId = 0;
  }
  void dispose() { if (disposed) return; closeCurrent(1000, "background"); disposed = true; reply = null; }
}
