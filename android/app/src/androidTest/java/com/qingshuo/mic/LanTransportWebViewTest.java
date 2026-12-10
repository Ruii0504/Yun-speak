package com.qingshuo.mic;

import android.test.InstrumentationTestCase;
import android.os.Looper;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.InputStream;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import okhttp3.Request;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Device-only synthetic regression for the production JS adapter + native bridge.
 * Uses real WebMessageListener/ReplyProxy and Android Base64, but a fake WebSocket sink.
 * Accepted/status arrive on a worker; JS sends PCM only after accepted with an exact numeric id.
 * Does NOT test microphone, AudioWorklet, TLS, LAN, foreground/focus policy or desktop input.
 * Reflection seeds an already-open socket to avoid a production seam or any external connection.
 * Compilation alone is not a passing device test. No microphone permission is requested.
 */
@SuppressWarnings("deprecation")
public final class LanTransportWebViewTest extends InstrumentationTestCase {
  private static final String EPOCH = "device-pcm-regression";
  private static final String START = "{\"type\":\"start\",\"id\":4294967295,\"protocol\":2}";
  private static final String ACCEPTED = "{\"type\":\"accepted\",\"id\":4294967295}";
  private static final String RECORDING = "{\"type\":\"status\",\"id\":4294967295,\"state\":\"recording\"}";
  private static final String IDLE = "{\"type\":\"status\",\"id\":4294967295,\"state\":\"idle\"}";
  private WebView web;
  private LocalPhonePage page;
  private LanWebSocketBridge bridge;
  private FakeSocket sink;

  public void testQsp2AndStatusAcrossRealWebMessageBridge() throws Exception { runProbe(3); }
  public void testFifteenSecondSyntheticPcmBurstAcrossRealWebMessageBridge() throws Exception { runProbe(750); }

  private void runProbe(int fullFrames) throws Exception {
    final String adapter;
    try (InputStream input = getInstrumentation().getTargetContext().getAssets().open("lan/transport.js")) {
      java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream();
      byte[] bytes = new byte[8192]; int n;
      while ((n = input.read(bytes)) != -1) output.write(bytes, 0, n);
      adapter = new String(output.toByteArray(), StandardCharsets.UTF_8);
    }
    CountDownLatch done = new CountDownLatch(1);
    AtomicReference<String> error = new AtomicReference<>(), result = new AtomicReference<>();
    sink = new FakeSocket(error, done);
    getInstrumentation().runOnMainSync(() -> {
      try {
        assertTrue(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER));
        bridge = new LanWebSocketBridge(null, EPOCH, text -> error.compareAndSet(null, text));
        Method factory = LanWebSocketBridge.class.getDeclaredMethod("listener", long.class);
        factory.setAccessible(true); sink.listener = (WebSocketListener) factory.invoke(bridge, 1L);
        web = new WebView(getInstrumentation().getTargetContext());
        web.getSettings().setJavaScriptEnabled(true);
        WebViewCompat.addWebMessageListener(web, "QingshuoNative", Collections.singleton(LocalPhonePage.ORIGIN),
            (view, message, origin, mainFrame, reply) -> {
              try {
                assertSame(Looper.getMainLooper(), Looper.myLooper());
                assertTrue(mainFrame); assertEquals("https", origin.getScheme()); assertEquals("appassets.androidplatform.net", origin.getHost()); assertTrue(origin.getPort() == -1 || origin.getPort() == 443);
                JSONObject m = new JSONObject(message.getData());
                assertEquals(EPOCH, m.getString("epoch")); assertEquals(1L, m.getLong("id"));
                if ("open".equals(m.getString("op"))) {
                  seed("socket", sink); seed("socketId", 1L); seed("reply", reply);
                  reply.postMessage(new JSONObject().put("epoch", EPOCH).put("id", 1)
                      .put("type", "open").toString());
                } else if ("test-accepted".equals(m.getString("op"))) {
                  // Only the real ReplyProxy -> JS callback may release the synthetic PCM.
                  assertEquals(1, sink.frames.size());
                  Field capture = LanWebSocketBridge.class.getDeclaredField("captureId");
                  capture.setAccessible(true); assertEquals(4294967295L, capture.getLong(bridge));
                  sink.acceptedSeen = true;
                } else if ("test-result".equals(m.getString("op"))) {
                  result.set(m.getString("data")); done.countDown();
                } else if ("test-error".equals(m.getString("op"))) {
                  error.set(m.getString("data")); done.countDown();
                } else bridge.handle(message.getData(), reply);
              } catch (Throwable failure) { error.set(failure.toString()); done.countDown(); }
            });
        String script = "const got=[];const report=(op,data)=>QingshuoNative.postMessage(JSON.stringify({epoch:'" + EPOCH + "',id:1,op,data}));"
            + "const s=QingshuoLanTransport.createWebSocket('wss://192.168.1.5:8443/ws?t='+'a'.repeat(32));"
            + "s.onerror=()=>report('test-error','socket error');"
            + "let accepted=false;s.onmessage=ev=>{try{const m=JSON.parse(ev.data);got.push(ev.data);"
            + "if(m.type==='accepted'){if(accepted||typeof m.id!=='number'||m.id!==4294967295)throw Error('accepted id/type');"
            + "accepted=true;report('test-accepted','number');submitFrames();}"
            + "if(m.state==='idle')report('test-result',JSON.stringify({received:got,buffered:s.bufferedAmount,readyState:s.readyState}));"
            + "}catch(e){report('test-error',String(e));}};"
            + "s.onopen=()=>s.send(" + JSONObject.quote(START) + ");"
            + "function submitFrames(){try{if(!accepted)throw Error('PCM before accepted');"
            + "for(let seq=1;seq<=" + (fullFrames + 1) + ";seq++){"
            + "const count=seq===" + (fullFrames + 1) + "?91:320;const length=16+count*2;"
            + "const storage=new Uint8Array(length+42).fill(238),bytes=storage.subarray(17,17+length),v=new DataView(storage.buffer,17,length);"
            + "v.setUint32(0,0x32505351,true);v.setUint32(4,0xffffffff,true);v.setUint32(8,seq,true);v.setUint32(12,count,true);"
            + "for(let i=16;i<length;i++)bytes[i]=(i+seq)&255;"
            + "s.send(seq%3===1?bytes.slice().buffer:seq%3===2?bytes:v);"
            + "}s.send(JSON.stringify({type:'stop',id:4294967295,frames:" + (fullFrames + 1)
            + ",samples:" + (fullFrames * 320 + 91) + "}));}catch(e){report('test-error',String(e));}}";
        String html = "<!doctype html><html><head></head><body><script>" + script + "</script></body></html>";
        page = new LocalPhonePage(html, adapter, JSONObject.quote(EPOCH), "\"https://192.168.1.5:8443\"");
        web.setWebViewClient(new LocalPhoneWebViewClient(page, new LocalPhoneWebViewClient.Events() {
          public void loaded(WebView view) { }
          public void failed(WebView view, String detail) { error.set(detail); done.countDown(); }
        }));
        web.loadUrl(LocalPhonePage.URL);
      } catch (Throwable failure) { error.set(failure.toString()); done.countDown(); }
    });
    assertTrue("Bridge timed out: " + error.get(), done.await(30, TimeUnit.SECONDS));
    assertNull(error.get()); assertNotNull(result.get());
    assertTrue("Return messages must originate from a worker", sink.returnedFromWorker);
    assertTrue("ReplyProxy accepted must reach the page before PCM", sink.acceptedSeen);
    assertEquals(fullFrames + 3, sink.frames.size()); assertEquals(START, sink.frames.get(0));
    for (int index = 1; index <= fullFrames + 1; index++) {
      assertTrue(sink.frames.get(index) instanceof byte[]);
      byte[] bytes = (byte[]) sink.frames.get(index);
      int samples = index == fullFrames + 1 ? 91 : 320;
      assertEquals(16 + 2 * samples, bytes.length);
      ByteBuffer header = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
      assertEquals(0x32505351, header.getInt(0)); assertEquals(-1, header.getInt(4));
      assertEquals(index, header.getInt(8)); assertEquals(samples, header.getInt(12));
      for (int offset = 16; offset < bytes.length; offset++) assertEquals((byte) ((offset + index) & 255), bytes[offset]);
    }
    JSONObject stop = new JSONObject((String) sink.frames.get(sink.frames.size() - 1));
    assertEquals("stop", stop.getString("type")); assertEquals(4294967295L, stop.getLong("id"));
    assertEquals(fullFrames + 1, stop.getInt("frames")); assertEquals(fullFrames * 320 + 91, stop.getInt("samples"));
    JSONObject outcome = new JSONObject(result.get()); assertEquals(0, outcome.getLong("buffered")); assertEquals(1, outcome.getInt("readyState"));
    JSONArray received = outcome.getJSONArray("received"); assertEquals(3, received.length());
    assertEquals(ACCEPTED, received.getString(0)); assertEquals(RECORDING, received.getString(1)); assertEquals(IDLE, received.getString(2));
  }

  private void seed(String name, Object value) throws Exception {
    Field field = LanWebSocketBridge.class.getDeclaredField(name); field.setAccessible(true); field.set(bridge, value);
  }
  private static final class FakeSocket implements WebSocket {
    final List<Object> frames = new ArrayList<>();
    WebSocketListener listener;
    final ExecutorService returns = Executors.newSingleThreadExecutor();
    final AtomicReference<String> error;
    final CountDownLatch done;
    boolean acceptedSeen;
    volatile boolean returnedFromWorker;
    FakeSocket(AtomicReference<String> error, CountDownLatch done) { this.error = error; this.done = done; }
    private void returnText(String... messages) {
      returns.execute(() -> {
        try {
          assertNotSame(Looper.getMainLooper(), Looper.myLooper());
          returnedFromWorker = true;
          for (String text : messages) listener.onMessage(this, text);
        } catch (Throwable failure) { error.set(failure.toString()); done.countDown(); }
      });
    }
    public Request request() { return new Request.Builder().url("https://192.168.1.5:8443/").build(); }
    public long queueSize() { return 0; }
    public boolean send(String text) {
      frames.add(text);
      if (START.equals(text)) returnText(ACCEPTED, RECORDING);
      else returnText(IDLE);
      return true;
    }
    public boolean send(ByteString bytes) {
      assertSame(Looper.getMainLooper(), Looper.myLooper());
      assertTrue("PCM cannot precede JS accepted", acceptedSeen);
      frames.add(bytes.toByteArray()); return true;
    }
    public boolean close(int code, String reason) { return true; }
    public void cancel() { }
  }
  @Override protected void tearDown() throws Exception {
    getInstrumentation().runOnMainSync(() -> {
      if (page != null) page.revoke();
      if (bridge != null) bridge.dispose();
      if (web != null) web.destroy();
    });
    if (sink != null) sink.returns.shutdownNow();
    super.tearDown();
  }
}
