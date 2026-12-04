package it.huiremote.udp;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Inet4Address;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import com.getcapacitor.JSArray;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/** Socket UDP minimali per RTP-MIDI (AppleMIDI). */
@CapacitorPlugin(name = "Udp")
public class UdpPlugin extends Plugin {

    private final Map<Integer, DatagramSocket> sockets = new ConcurrentHashMap<>();
    private final AtomicInteger nextId = new AtomicInteger(1);
    private final ExecutorService sender = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void open(PluginCall call) {
        int port = call.getInt("port", 0);
        try {
            final DatagramSocket socket = new DatagramSocket(null);
            socket.setReuseAddress(false);
            socket.bind(new InetSocketAddress(port));
            final int id = nextId.getAndIncrement();
            sockets.put(id, socket);

            Thread reader = new Thread(() -> {
                byte[] buf = new byte[4096];
                while (!socket.isClosed()) {
                    try {
                        DatagramPacket p = new DatagramPacket(buf, buf.length);
                        socket.receive(p);
                        JSObject msg = new JSObject();
                        msg.put("id", id);
                        msg.put("data", Base64.encodeToString(p.getData(), p.getOffset(), p.getLength(), Base64.NO_WRAP));
                        msg.put("host", p.getAddress().getHostAddress());
                        msg.put("port", p.getPort());
                        notifyListeners("message", msg);
                    } catch (Exception e) {
                        break;
                    }
                }
            }, "udp-reader-" + id);
            reader.setDaemon(true);
            reader.start();

            JSObject ret = new JSObject();
            ret.put("id", id);
            ret.put("port", socket.getLocalPort());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("bind failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void send(PluginCall call) {
        final Integer id = call.getInt("id");
        final String host = call.getString("host");
        final Integer port = call.getInt("port");
        final String data = call.getString("data");
        final DatagramSocket socket = id == null ? null : sockets.get(id);
        if (socket == null || host == null || port == null || data == null) {
            call.reject("invalid arguments");
            return;
        }
        sender.execute(() -> {
            try {
                byte[] b = Base64.decode(data, Base64.NO_WRAP);
                socket.send(new DatagramPacket(b, b.length, InetAddress.getByName(host), port));
                call.resolve();
            } catch (Exception e) {
                call.reject("send failed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void addresses(PluginCall call) {
        JSArray list = new JSArray();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (a instanceof Inet4Address) list.put(a.getHostAddress());
                }
            }
        } catch (Exception ignored) {}
        JSObject ret = new JSObject();
        ret.put("addresses", list);
        call.resolve(ret);
    }

    @PluginMethod
    public void close(PluginCall call) {
        Integer id = call.getInt("id");
        DatagramSocket s = id == null ? null : sockets.remove(id);
        if (s != null) s.close();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        for (DatagramSocket s : sockets.values()) s.close();
        sockets.clear();
        sender.shutdownNow();
    }
}
