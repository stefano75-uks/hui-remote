// "Finto Pro Tools" raggiungibile via RTP-MIDI: utile per provare l'app senza studio.
//   node tools/fake-protools.mjs [porta=5004]
import dgram from 'node:dgram';
import { SimHost } from '../src/core/sim.js';
import { MidiParser } from '../src/core/hui.js';
import { parseMidiList, buildRtpPacket } from '../src/core/rtpmidi.js';

export function startFakeProTools(port = 5004, log = console.log) {
  const ctrl = dgram.createSocket('udp4'), data = dgram.createSocket('udp4');
  const ssrc = 0x12345678;
  let peer = null, seq = 1, sim = null;
  const splitter = new MidiParser((m) => {
    if (!peer?.data) return;
    const pkt = buildRtpPacket(seq++, Date.now() & 0xffffffff, ssrc, [m]);
    data.send(pkt, peer.data.port, peer.data.address);
  });
  const unitLike = { feed: (bytes) => splitter.feed(bytes) };

  function onApple(sock, which, b, r) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const cmd = String.fromCharCode(b[2], b[3]);
    if (cmd === 'IN') {
      const ok = Buffer.alloc(16 + 11);
      ok.writeUInt16BE(0xffff, 0); ok.write('OK', 2); ok.writeUInt32BE(2, 4);
      ok.writeUInt32BE(dv.getUint32(8), 8); ok.writeUInt32BE(ssrc, 12); ok.write('FakeSession', 16);
      sock.send(ok, r.port, r.address);
      peer = peer || {};
      peer[which] = r;
      if (which === 'data') { log(`[fake PT] client connesso da ${r.address}`); if (!sim) sim = new SimHost(unitLike, 0); }
    } else if (cmd === 'CK' && b[8] === 0) {
      const out = Buffer.from(b); out.writeUInt32BE(ssrc, 4); out[8] = 1;
      out.writeBigUInt64BE(BigInt(Date.now()) * 10n, 20);
      sock.send(out, r.port, r.address);
    } else if (cmd === 'BY') {
      log('[fake PT] client disconnesso'); peer = null; sim?.destroy(); sim = null;
    }
  }
  ctrl.on('message', (m, r) => { const b = new Uint8Array(m); if (b[0] === 0xff && b[1] === 0xff) onApple(ctrl, 'ctrl', b, r); });
  data.on('message', (m, r) => {
    const b = new Uint8Array(m);
    if (b[0] === 0xff && b[1] === 0xff) return onApple(data, 'data', b, r);
    let off = 12 + (b[0] & 0x0f) * 4; const f = b[off]; let len = f & 0x0f;
    if (f & 0x80) { len = (len << 8) | b[off + 1]; off += 2; } else off++;
    parseMidiList(b.subarray(off, off + len), !!(f & 0x20)).forEach((msg) => sim?.receive(msg));
  });
  ctrl.bind(port); data.bind(port + 1);
  log(`[fake PT] sessione RTP-MIDI in ascolto su UDP ${port}/${port + 1}`);
  return { close() { sim?.destroy(); ctrl.close(); data.close(); } };
}

export function startFakeInitiator(host, port, log = console.log) {
  // Si comporta come rtpMIDI che preme "Connect" verso l'app, con Pro Tools simulato dietro
  const ctrl = dgram.createSocket('udp4'), data = dgram.createSocket('udp4');
  const ssrc = 0x0badf00d, token = 0x1234abcd;
  let seq = 1, sim = null, connected = false;
  const splitter = new MidiParser((m) => { if (connected) data.send(buildRtpPacket(seq++, 0, ssrc, [m]), port + 1, host); });
  const inv = () => { const b = Buffer.alloc(16 + 8); b.writeUInt16BE(0xffff, 0); b.write('IN', 2); b.writeUInt32BE(2, 4); b.writeUInt32BE(token, 8); b.writeUInt32BE(ssrc, 12); b.write('genesis', 16); return b; };
  ctrl.on('message', (m) => { if (m[2] === 0x4f && m[3] === 0x4b) { log('[fake rtpMIDI] OK su controllo'); data.send(inv(), port + 1, host); } });
  data.on('message', (m) => {
    if (m[0] === 0xff && m[2] === 0x4f && m[3] === 0x4b) { log('[fake rtpMIDI] OK su dati: collegato'); connected = true; sim = new SimHost({ feed: (b) => splitter.feed(b) }, 0); return; }
    if (m[0] === 0xff) { if (m[2] === 0x43 && m[8] === 1) { const o = Buffer.from(m); o[8] = 2; data.send(o, port + 1, host); } return; }
    const b = new Uint8Array(m); let off = 12 + (b[0] & 0x0f) * 4; const f = b[off]; let len = f & 0x0f;
    if (f & 0x80) { len = (len << 8) | b[off + 1]; off += 2; } else off++;
    parseMidiList(b.subarray(off, off + len), !!(f & 0x20)).forEach((msg) => sim?.receive(msg));
  });
  ctrl.bind(0, () => data.bind(ctrl.address().port + 1, () => ctrl.send(inv(), port, host)));
  const ck = setInterval(() => { if (!connected) return; const o = Buffer.alloc(36); o.writeUInt16BE(0xffff, 0); o.write('CK', 2); o.writeUInt32BE(ssrc, 4); o[8] = 0; o.writeBigUInt64BE(BigInt(Date.now()) * 10n, 12); data.send(o, port + 1, host); }, 2000);
  return { close() { clearInterval(ck); sim?.destroy(); try { ctrl.close(); data.close(); } catch {} } };
}

if (import.meta.url === `file://${process.argv[1]}`) startFakeProTools(+(process.argv[2] || 5004));
