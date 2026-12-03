// Adattatore UDP per Node.js (usato da Electron e dai test)
import dgram from 'node:dgram';
export function createNodeUdp() {
  const socks = new Map(), listeners = new Set();
  let next = 1;
  return {
    open(port) {
      return new Promise((resolve, reject) => {
        const s = dgram.createSocket('udp4'), id = next++;
        s.once('error', reject);
        s.bind(port, () => {
          s.off('error', reject);
          s.on('error', () => {});
          s.on('message', (msg, r) => listeners.forEach((cb) => cb(id, new Uint8Array(msg), r.address, r.port)));
          socks.set(id, s);
          resolve({ id, port: s.address().port });
        });
      });
    },
    send(id, host, port, data) {
      const s = socks.get(id);
      if (!s) return Promise.reject(new Error('no socket'));
      return new Promise((res, rej) => s.send(Buffer.from(data), port, host, (e) => (e ? rej(e) : res())));
    },
    close(id) { const s = socks.get(id); if (s) { socks.delete(id); try { s.close(); } catch {} } },
    addListener(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
}
