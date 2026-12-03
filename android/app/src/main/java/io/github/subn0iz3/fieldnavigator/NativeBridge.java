package io.github.subn0iz3.fieldnavigator;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.wifi.WifiManager;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * What a WebView cannot do for itself. This class only moves bytes; all
 * protocol logic (pairing, signing, framing, SSDP parsing) is the TypeScript.
 *
 *   HTTP   cerebellum sends no CORS headers, so the page cannot fetch it.
 *   UDP    commands out on :3201, pushes in on :5002.
 *   SSDP   a multicast search: UDP plus a multicast lock.
 *
 * @JavascriptInterface methods run on a binder thread and must not block, so
 * each takes a request id, works on a pool, and settles the JS promise later.
 */
public class NativeBridge {
  private final WebView webView;
  private final Context context;
  private final SharedPreferences prefs;
  private final ExecutorService pool = Executors.newCachedThreadPool();
  /**
   * Response bodies awaiting takeBody(). A layout can be well over 100KB, too
   * much to splice into evaluateJavascript, so a settle carries only the status.
   */
  private final Map<String, String> bodies = new ConcurrentHashMap<>();
  private DatagramSocket pushSocket;
  private WifiManager.MulticastLock multicastLock;

  NativeBridge(Context context, WebView webView) {
    this.context = context;
    this.webView = webView;
    this.prefs = context.getSharedPreferences("fieldnav", Context.MODE_PRIVATE);
  }

  // ---- promise plumbing ---------------------------------------------------

  private void settle(String id, JSONObject value, String error) {
    JSONObject msg = new JSONObject();
    try {
      msg.put("id", id);
      if (error != null) msg.put("error", error); else msg.put("value", value);
    } catch (Exception e) { return; }
    // UI thread only. The payload goes in as a quoted JSON string, never as
    // code: it carries device names and XML from the network.
    final String literal = JSONObject.quote(msg.toString());
    webView.post(() -> webView.evaluateJavascript("window.__fieldnav.settle(" + literal + ")", null));
  }

  private void emit(String event, JSONObject value) {
    JSONObject msg = new JSONObject();
    try { msg.put("event", event); msg.put("value", value); } catch (Exception e) { return; }
    final String literal = JSONObject.quote(msg.toString());
    webView.post(() -> webView.evaluateJavascript("window.__fieldnav.emit(" + literal + ")", null));
  }

  // ---- storage: the pairing has to outlive the process --------------------

  @JavascriptInterface
  public String load(String key) { return prefs.getString(key, null); }

  @JavascriptInterface
  public void save(String key, String value) { prefs.edit().putString(key, value).apply(); }

  @JavascriptInterface
  public void remove(String key) { prefs.edit().remove(key).apply(); }

  // ---- the address the controller should send pushes back to --------------

  /**
   * The first non-loopback IPv4 address. Pairing registers it as the address
   * the controller sends pushes to, so it must be reachable from the controller.
   */
  @JavascriptInterface
  public String localIp() {
    try {
      for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
        if (!ni.isUp() || ni.isLoopback()) continue;
        for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
          InetAddress addr = ia.getAddress();
          if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) return addr.getHostAddress();
        }
      }
    } catch (Exception ignored) { }
    return "";
  }

  // ---- HTTP ---------------------------------------------------------------

  @JavascriptInterface
  public void http(String id, String method, String url, String headersJson, String bodyBase64) {
    pool.execute(() -> {
      HttpURLConnection conn = null;
      try {
        conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(15000);
        conn.setInstanceFollowRedirects(false);
        if (headersJson != null && !headersJson.isEmpty()) {
          JSONObject headers = new JSONObject(headersJson);
          for (String k : jsonKeys(headers)) conn.setRequestProperty(k, headers.getString(k));
        }
        if (bodyBase64 != null && !bodyBase64.isEmpty()) {
          conn.setDoOutput(true);
          byte[] body = Base64.decode(bodyBase64, Base64.NO_WRAP);
          try (OutputStream os = conn.getOutputStream()) { os.write(body); }
        }
        int status = conn.getResponseCode();
        // cerebellum puts its reason in the error body; getInputStream()
        // throws for 4xx/5xx.
        InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        byte[] bytes = in == null ? new byte[0] : readAll(in);

        JSONObject headers = new JSONObject();
        for (Map.Entry<String, List<String>> e : conn.getHeaderFields().entrySet()) {
          if (e.getKey() == null || e.getValue().isEmpty()) continue;
          headers.put(e.getKey().toLowerCase(), e.getValue().get(0));
        }
        bodies.put(id, Base64.encodeToString(bytes, Base64.NO_WRAP));
        JSONObject out = new JSONObject();
        out.put("status", status);
        out.put("headers", headers);
        settle(id, out, null);
      } catch (Exception e) {
        settle(id, null, String.valueOf(e.getMessage()));
      } finally {
        if (conn != null) conn.disconnect();
      }
    });
  }

  /** Collect (and remove) the body for a settled request. */
  @JavascriptInterface
  public String takeBody(String id) {
    String body = bodies.remove(id);
    return body == null ? "" : body;
  }

  // ---- UDP ----------------------------------------------------------------

  /** Fire-and-forget: cerebellum never answers on the command socket. */
  @JavascriptInterface
  public void udpSend(String id, String host, int port, String dataBase64) {
    pool.execute(() -> {
      try (DatagramSocket socket = new DatagramSocket()) {
        byte[] data = Base64.decode(dataBase64, Base64.NO_WRAP);
        socket.send(new DatagramPacket(data, data.length, InetAddress.getByName(host), port));
        settle(id, new JSONObject(), null);
      } catch (Exception e) {
        settle(id, null, String.valueOf(e.getMessage()));
      }
    });
  }

  /**
   * Listen for pushes. Frames go up raw (base64); src/protocol/pushUpdate.ts
   * inflates them and checks the HMAC.
   */
  @JavascriptInterface
  public void udpListen(String id, int port) {
    pool.execute(() -> {
      try {
        if (pushSocket != null) pushSocket.close();
        pushSocket = new DatagramSocket(null);
        pushSocket.setReuseAddress(true);
        pushSocket.bind(new InetSocketAddress(port));
        settle(id, new JSONObject(), null);
        byte[] buf = new byte[65535];
        while (!pushSocket.isClosed()) {
          DatagramPacket packet = new DatagramPacket(buf, buf.length);
          pushSocket.receive(packet);
          JSONObject frame = new JSONObject();
          frame.put("from", packet.getAddress().getHostAddress());
          frame.put("data", Base64.encodeToString(packet.getData(), packet.getOffset(),
              packet.getLength(), Base64.NO_WRAP));
          emit("push", frame);
        }
      } catch (Exception e) {
        // A closed socket during teardown is not a failure worth reporting.
        if (pushSocket != null && !pushSocket.isClosed()) {
          JSONObject err = new JSONObject();
          try { err.put("message", String.valueOf(e.getMessage())); } catch (Exception ignored) { }
          emit("pushError", err);
        }
      }
    });
  }

  @JavascriptInterface
  public void udpStopListening() {
    if (pushSocket != null) { pushSocket.close(); pushSocket = null; }
  }

  // ---- SSDP discovery -----------------------------------------------------

  /**
   * Send a search on every interface and collect what answers. One socket per
   * interface address: left to itself the OS may send multicast out of the
   * wrong one (a VPN tunnel, say). Same approach as src/transport/nodeDiscovery.ts.
   */
  @JavascriptInterface
  public void discover(String id, String requestBase64, String group, int port, int timeoutMs) {
    pool.execute(() -> {
      acquireMulticastLock();
      JSONArray replies = new JSONArray();
      List<DatagramSocket> sockets = new ArrayList<>();
      try {
        byte[] request = Base64.decode(requestBase64, Base64.NO_WRAP);
        InetAddress groupAddr = InetAddress.getByName(group);

        for (String local : localAddresses()) {
          try {
            DatagramSocket socket = new DatagramSocket(new InetSocketAddress(InetAddress.getByName(local), 0));
            socket.setSoTimeout(200);
            socket.setBroadcast(true);
            sockets.add(socket);
            socket.send(new DatagramPacket(request, request.length, groupAddr, port));
          } catch (Exception ignored) {
            // A down or non-multicast interface is normal; the others answer.
          }
        }

        long deadline = System.currentTimeMillis() + timeoutMs;
        boolean asked_again = false;
        byte[] buf = new byte[8192];
        while (System.currentTimeMillis() < deadline) {
          // UDP may drop the first search: ask once more, halfway through.
          if (!asked_again && System.currentTimeMillis() > deadline - timeoutMs / 2) {
            asked_again = true;
            for (DatagramSocket s : sockets) {
              try { s.send(new DatagramPacket(request, request.length, groupAddr, port)); }
              catch (Exception ignored) { }
            }
          }
          for (DatagramSocket socket : sockets) {
            try {
              DatagramPacket packet = new DatagramPacket(buf, buf.length);
              socket.receive(packet);
              JSONObject reply = new JSONObject();
              reply.put("from", packet.getAddress().getHostAddress());
              reply.put("data", Base64.encodeToString(packet.getData(), packet.getOffset(),
                  packet.getLength(), Base64.NO_WRAP));
              replies.put(reply);
            } catch (Exception ignored) {
              // Socket timeout: nothing on this interface just now.
            }
          }
        }
        JSONObject out = new JSONObject();
        out.put("replies", replies);
        settle(id, out, null);
      } catch (Exception e) {
        settle(id, null, String.valueOf(e.getMessage()));
      } finally {
        for (DatagramSocket s : sockets) s.close();
        releaseMulticastLock();
      }
    });
  }

  /**
   * Without a multicast lock Android drops incoming multicast, and discovery
   * returns an empty list with no error.
   */
  private void acquireMulticastLock() {
    try {
      WifiManager wifi = (WifiManager) context.getApplicationContext()
          .getSystemService(Context.WIFI_SERVICE);
      if (wifi == null) return;
      multicastLock = wifi.createMulticastLock("fieldnav-discovery");
      multicastLock.setReferenceCounted(true);
      multicastLock.acquire();
    } catch (Exception ignored) { }
  }

  private void releaseMulticastLock() {
    try { if (multicastLock != null && multicastLock.isHeld()) multicastLock.release(); }
    catch (Exception ignored) { }
    multicastLock = null;
  }

  // ---- odds and ends ------------------------------------------------------

  private List<String> localAddresses() {
    List<String> out = new ArrayList<>();
    try {
      for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
        if (!ni.isUp() || ni.isLoopback()) continue;
        for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
          InetAddress addr = ia.getAddress();
          if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) out.add(addr.getHostAddress());
        }
      }
    } catch (Exception ignored) { }
    return out;
  }

  private static List<String> jsonKeys(JSONObject o) {
    List<String> keys = new ArrayList<>();
    for (java.util.Iterator<String> i = o.keys(); i.hasNext(); ) keys.add(i.next());
    return keys;
  }

  private static byte[] readAll(InputStream in) throws Exception {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] chunk = new byte[8192];
    int n;
    while ((n = in.read(chunk)) > 0) out.write(chunk, 0, n);
    return out.toByteArray();
  }
}
