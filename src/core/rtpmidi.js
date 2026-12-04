/*
 * Client RTP-MIDI / AppleMIDI (RFC 6295 + protocollo di sessione Apple).
 * Si collega a una "Sessione di rete" MIDI di macOS (Configurazione MIDI Audio)
 * o a rtpMIDI su Windows, che Pro Tools vede come una normale porta MIDI.
 *
 * L'adattatore UDP deve fornire:
 *   open(port) -> Promise<{id, port}>     (port 0 = qualsiasi)
 *   send(id, host, port, Uint8Array) -> Promise
 *   close(id)
 *   addListener(cb(id, Uint8Array, host, port)) -> funzione per rimuoverlo
 */
import { Emitter } from './emitter.js';

const SIG = 0xffff;
const CMD = { IN: 0x494e, OK: 0x4f4b, NO: 0x4e4f, BY: 0x4259, CK: 0x434b, RS: 0x5253 };
const rand32 = () => (Math.random() * 0x100000000) >>> 0;
const now100us = () => BigInt(Math.floor((typeof performance !== 'undefined' ? performance.now() : Date.now()) * 10));

function dataLen(status) {
  const hi = status & 0xf0;
  if (hi === 0xc0 || hi === 0xd0) return 1;
  if (hi < 0xf0) return 2;
  if (status === 0xf1 || status === 0xf3) return 1;
  if (status === 0xf2) return 2;
  return 0;
}

/** Estrae i messaggi MIDI dalla "MIDI list" di un pacchetto RTP-MIDI. */
export function parseMidiList(list, zFlag) {
  const out = [];
  let i = 0, rs = 0, first = true;
  while (i < list.length) {
    if (!first || zFlag) { // delta time (VLQ, max 4 byte)
      let k = 0;
      while (i < list.length && list[i] & 0x80 && k < 3) { i++; k++; }
      i++;
    }
    first = false;
    if (i >= list.length) break;
    const b = list[i];
    if (b === 0xf0 || b === 0xf7) { // SysEx completo o segmento
      let j = i + 1;
      while (j < list.length && list[j] !== 0xf7 && list[j] !== 0xf0 && list[j] !== 0xf4) j++;
      out.push(Array.from(list.slice(i, j + 1)));
      i = j + 1;
      continue;
    }
    let status;
    if (b & 0x80) { status = b; i++; if (b < 0xf0) rs = b; }
    else { status = rs; if (!status) break; }
    const n = dataLen(status);
    out.push([status, ...list.slice(i, i + n)]);
    i += n;
  }
  return out;
}

/** Costruisce un pacchetto RTP-MIDI (senza recovery journal). */
export function buildRtpPacket(seq, ts, ssrc, messages) {
  const list = [];
  messages.forEach((m, k) => { if (k > 0) list.push(0x00); list.push(...m); });
  const hdr = list.length <= 15 ? [list.length] : [0x80 | ((list.length >> 8) & 0x0f), list.length & 0xff];
  const buf = new Uint8Array(12 + hdr.length + list.length);
  const dv = new DataView(buf.buffer);
  buf[0] = 0x80; buf[1] = 0x61;
  dv.setUint16(2, seq & 0xffff);
  dv.setUint32(4, ts >>> 0);
  dv.setUint32(8, ssrc >>> 0);
  buf.set(hdr, 12);
  buf.set(list, 12 + hdr.length);
  return buf;
}

export class RtpMidiSession extends Emitter {
  /**
   * @param adapter adattatore UDP
   * @param opts {host, port (controllo, default 5004), name}
   */
  constructor(adapter, opts) {
    super();
    this.a = adapter;
    this.host = opts.host;
    this.port = +opts.port || 5004;
    this.peerCtrl = this.port;
    this.peerData = this.port + 1;
    this.name = opts.name || 'HUI Remote';
    this.ssrc = rand32();
    this.token = rand32();
    this.seq = rand32() & 0xffff;
    this.state = 'idle';
    this.queue = [];
    this.sysexBuf = null;
    this.lastRxSeq = null;
    this.rsSent = null;
    this.lastSyncReply = 0;
    this.timers = [];
  }

  // ---------------------------------------------------------- connessione
  async connect() {
    this.state = 'connecting';
    this.emit('state', this.state);
    await this._openPair();
    this.log(`Porte locali aperte: ${this.ctrl.port} (controllo) e ${this.data.port} (dati)`);
    this.unlisten = this.a.addListener((id, data, host, port) => this._onPacket(id, data, host, port));
    this.log(`Invito alla sessione su ${this.host}:${this.port} (controllo)…`);
    await this._invite(this.ctrl, this.port);
    this.log(`OK da "${this.remoteName}" sulla porta di controllo. Invito sulla porta dati ${this.port + 1}…`);
    await this._invite(this.data, this.port + 1);
    this.log('OK anche sulla porta dati: sessione RTP-MIDI attiva.');
    this.state = 'connected';
    this.emit('state', this.state);
    this.lastSyncReply = Date.now();
    // sincronizzazione clock: veloce all'inizio, poi ogni 10 s
    let n = 0;
    const sync = () => {
      if (this.state !== 'connected') return;
      this._sendCK(0, now100us(), 0n, 0n);
      if (Date.now() - this.lastSyncReply > 35000) this._lost('timeout');
      this.timers.push(setTimeout(sync, ++n < 6 ? 1500 : 10000));
    };
    sync();
    this.timers.push(setInterval(() => this._feedback(), 1000));
  }

  log(t) { this.emit('log', t); }

  async _openPair() {
    // 1) porta scelta dal sistema (evita le zone riservate da Hyper-V/WSL su Windows)
    // 2) poi porte casuali in zone diverse
    let lastErr = '';
    const candidates = [0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 20; k++) candidates.push((k % 2 ? 20000 : 52000) + 2 * Math.floor(Math.random() * 5000));
    for (const p of candidates) {
      let c;
      try { c = await this.a.open(p); } catch (e) { lastErr = String(e && e.message || e); continue; }
      try {
        const d = await this.a.open(c.port + 1);
        this.ctrl = c; this.data = d;
        return;
      } catch (e) { lastErr = String(e && e.message || e); this.a.close(c.id); }
    }
    throw new Error(`Impossibile aprire le porte UDP locali (${lastErr})`);
  }

  _invite(sock, port) {
    return new Promise((resolve, reject) => {
      let tries = 0;
      const pkt = this._sessionPacket(CMD.IN, true);
      const send = () => {
        if (tries++ >= 6) { cleanup(); reject(new Error(`Nessuna risposta da ${this.host}:${port} dopo 6 tentativi`)); return; }
        if (tries > 1) this.log(`  …nessuna risposta, tentativo ${tries}/6`);
        this.a.send(sock.id, this.host, port, pkt).catch((e) => this.log(`  ERRORE invio a ${this.host}:${port}: ${e && e.message || e}`));
      };
      const timer = setInterval(send, 1000);
      const cleanup = () => { clearInterval(timer); this.off('_reply', onReply); this._cancelInvite = null; };
      this._cancelInvite = () => { cleanup(); reject(new Error('annullato')); };
      const onReply = (id, cmd, token, name) => {
        if (id !== sock.id || token !== this.token) return;
        cleanup();
        if (cmd === CMD.OK) { this.remoteName = name; resolve(); }
        else reject(new Error('Invito rifiutato dalla sessione di rete'));
      };
      this.on('_reply', onReply);
      send();
    });
  }

  _sessionPacket(cmd, withName) {
    const name = withName ? new TextEncoder().encode(this.name) : new Uint8Array(0);
    const buf = new Uint8Array(16 + (withName ? name.length + 1 : 0));
    const dv = new DataView(buf.buffer);
    dv.setUint16(0, SIG); dv.setUint16(2, cmd);
    dv.setUint32(4, 2); dv.setUint32(8, this.token); dv.setUint32(12, this.ssrc);
    if (withName) buf.set(name, 16);
    return buf;
  }

  _sendCK(count, t1, t2, t3) {
    const buf = new Uint8Array(36);
    const dv = new DataView(buf.buffer);
    dv.setUint16(0, SIG); dv.setUint16(2, CMD.CK);
    dv.setUint32(4, this.ssrc); buf[8] = count;
    dv.setBigUint64(12, t1); dv.setBigUint64(20, t2); dv.setBigUint64(28, t3);
    this.a.send(this.data.id, this.host, this.peerData, buf).catch(() => {});
  }

  _feedback() {
    if (this.state === 'connected' && this._tr && Date.now() - this._tr.last > 10000) this._traffic('tick', []);
    else if (this.state === 'connected' && !this._tr) this._tr = { in: 0, out: 0, tick: 0, shown: { in: 0, out: 0, tick: 99 }, last: Date.now() };
    if (this.lastRxSeq === null || this.lastRxSeq === this.rsSent) return;
    const buf = new Uint8Array(12);
    const dv = new DataView(buf.buffer);
    dv.setUint16(0, SIG); dv.setUint16(2, CMD.RS);
    dv.setUint32(4, this.ssrc); dv.setUint32(8, (this.lastRxSeq << 16) >>> 0);
    this.a.send(this.ctrl.id, this.host, this.peerCtrl, buf).catch(() => {});
    this.rsSent = this.lastRxSeq;
  }

  // ---------------------------------------------------------- ricezione
  _onPacket(id, b, host, port) {
    if (!this.ctrl || (id !== this.ctrl.id && id !== this.data.id)) return;
    if (b.length < 4) return;
    if (this.state === 'connecting') this.log(`  ricevuto pacchetto da ${host}:${port} (${b.length} byte, ${b[0] === 0xff ? String.fromCharCode(b[2], b[3]) : 'RTP'})`);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (dv.getUint16(0) === SIG) {
      const cmd = dv.getUint16(2);
      if ((cmd === CMD.OK || cmd === CMD.NO) && b.length >= 16) {
        let name = '';
        if (b.length > 16) { const end = b.indexOf(0, 16); name = new TextDecoder().decode(b.slice(16, end < 0 ? b.length : end)); }
        this.emit('_reply', id, cmd, dv.getUint32(8), name);
      } else if (cmd === CMD.CK && b.length >= 36) {
        const count = b[8];
        const t1 = dv.getBigUint64(12), t2 = dv.getBigUint64(20);
        if (count === 0) this._sendCK(1, t1, now100us(), 0n);
        else if (count === 1) { this._sendCK(2, t1, t2, now100us()); this.lastSyncReply = Date.now(); }
        else this.lastSyncReply = Date.now();
      } else if (cmd === CMD.IN && b.length >= 16) {
        this._onInvite(id, dv.getUint32(8), b, host, port);
      } else if (cmd === CMD.BY) {
        this._lost('La sessione è stata chiusa dal computer');
      }
      return;
    }
    // pacchetto RTP-MIDI
    if ((b[0] & 0xc0) !== 0x80 || (b[1] & 0x7f) !== 0x61 || id !== this.data.id || this.state !== 'connected') return;
    this.lastRxSeq = dv.getUint16(2);
    let off = 12 + (b[0] & 0x0f) * 4;
    if (off >= b.length) return;
    const flags = b[off];
    let len = flags & 0x0f;
    if (flags & 0x80) { len = (len << 8) | b[off + 1]; off += 2; } else off += 1;
    const msgs = parseMidiList(b.subarray(off, off + len), !!(flags & 0x20));
    for (const m of msgs) this._deliver(m);
  }

  _onInvite() { /* l'iniziatore non accetta inviti */ }

  _traffic(dir, m) {
    // diagnostica: primi messaggi in chiaro, poi un riepilogo ogni 10 s
    const t = (this._tr ||= { in: 0, out: 0, shown: { in: 0, out: 0 }, last: Date.now() });
    if (dir !== 'tick') t[dir]++;
    if (dir !== 'tick' && t.shown[dir] < 4) {
      t.shown[dir]++;
      const hex = Array.from(m.slice(0, 12), (x) => x.toString(16).padStart(2, '0')).join(' ');
      this.log(`  MIDI ${dir === 'in' ? 'ricevuto dal PC' : 'inviato al PC'}: ${hex}${m.length > 12 ? ' …' : ''}`);
    }
    if (Date.now() - t.last > 10000) {
      t.last = Date.now();
      this.log(`  traffico MIDI ultimi 10 s: ricevuti ${t.in}, inviati ${t.out}${t.in === 0 ? ' – Pro Tools non sta inviando nulla su questa sessione' : ''}`);
      t.in = 0; t.out = 0;
    }
  }

  _deliver(m) {
    this._traffic('in', m);
    if (m[0] !== 0xf0 && m[0] !== 0xf7) { this.emit('midi', m); return; }
    const last = m[m.length - 1];
    if (m[0] === 0xf0 && last === 0xf7) { this.emit('midi', m); return; }
    if (m[0] === 0xf0 && last === 0xf0) { this.sysexBuf = m.slice(0, -1); return; }      // primo segmento
    if (m[0] === 0xf7 && this.sysexBuf) {
      if (last === 0xf0) this.sysexBuf.push(...m.slice(1, -1));                             // segmento centrale
      else if (last === 0xf7) { this.emit('midi', [...this.sysexBuf, ...m.slice(1)]); this.sysexBuf = null; } // ultimo
      else this.sysexBuf = null;
    }
  }

  // ---------------------------------------------------------- invio
  send(msg) {
    if (this.state !== 'connected') return;
    this._traffic('out', msg);
    this.queue.push(msg);
    if (this.queue.length === 1) queueMicrotask(() => this._flush());
  }
  _flush() {
    while (this.queue.length) {
      const batch = this.queue.splice(0, 60);
      this.seq = (this.seq + 1) & 0xffff;
      const pkt = buildRtpPacket(this.seq, Number(now100us() & 0xffffffffn), this.ssrc, batch);
      this.a.send(this.data.id, this.host, this.peerData, pkt).catch(() => {});
    }
  }

  // ---------------------------------------------------------- chiusura
  _lost(reason) {
    if (this.state === 'closed') return;
    this._cleanup();
    this.emit('state', 'closed', reason);
  }
  disconnect() {
    if (this.ctrl && this.state === 'connected') {
      this.a.send(this.ctrl.id, this.host, this.peerCtrl, this._sessionPacket(CMD.BY, false)).catch(() => {});
    }
    this._cleanup();
  }
  _cleanup() {
    if (this._cancelInvite) this._cancelInvite();
    this.state = 'closed';
    this.timers.forEach((t) => { clearTimeout(t); clearInterval(t); });
    this.timers = [];
    if (this.unlisten) this.unlisten();
    const c = this.ctrl, d = this.data;
    setTimeout(() => { if (c) this.a.close(c.id); if (d) this.a.close(d.id); }, 100);
  }
}


/**
 * Modalità "in ascolto": l'app è la sessione e il PC (rtpMIDI › Directory,
 * oppure la Sessione di rete del Mac) si collega a lei.
 */
export class RtpMidiListener extends RtpMidiSession {
  constructor(adapter, opts) {
    super(adapter, { host: '', port: +opts.listenPort || 5006, name: opts.name });
    this.listenPort = +opts.listenPort || 5006;
  }
  async connect() {
    this.state = 'connecting';
    this.emit('state', this.state);
    let err = null;
    for (let k = 0; k < 8; k++) {           // le porte di una connessione precedente possono essere in chiusura
      try {
        this.ctrl = await this.a.open(this.listenPort);
        this.data = await this.a.open(this.listenPort + 1);
        err = null; break;
      } catch (e) {
        err = e;
        if (this.ctrl) { this.a.close(this.ctrl.id); this.ctrl = null; }
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (err) {
      const e = err;
      throw new Error(`Impossibile ascoltare sulle porte ${this.listenPort}/${this.listenPort + 1} (${e && e.message || e}). Prova un'altra porta di ascolto.`);
    }
    this.unlisten = this.a.addListener((id, data, host, port) => this._onPacket(id, data, host, port));
    this.log(`In ascolto sulle porte ${this.listenPort} (controllo) e ${this.listenPort + 1} (dati). In attesa che il PC si colleghi…`);
    this.timers.push(setInterval(() => {
      if (this.state === 'connected' && Date.now() - this.lastSyncReply > 60000) this._waitAgain('nessun segnale dal PC da 60 s');
    }, 5000));
  }
  _onInvite(id, token, b, host, port) {
    let name = '';
    const end = b.indexOf(0, 16);
    if (b.length > 16) name = new TextDecoder().decode(b.slice(16, end < 0 ? b.length : end));
    const nameBytes = new TextEncoder().encode(this.name);
    const ok = new Uint8Array(16 + nameBytes.length + 1);
    const dv = new DataView(ok.buffer);
    dv.setUint16(0, 0xffff); dv.setUint16(2, 0x4f4b);
    dv.setUint32(4, 2); dv.setUint32(8, token); dv.setUint32(12, this.ssrc);
    ok.set(nameBytes, 16);
    this.a.send(id, host, port, ok).catch(() => {});
    if (id === this.ctrl.id) {
      this.host = host; this.peerCtrl = port; this.remoteName = name;
      this.log(`Invito ricevuto da "${name}" (${host}:${port}) sulla porta di controllo: accettato.`);
    } else if (id === this.data.id) {
      this.host = host; this.peerData = port; this.remoteName = name || this.remoteName;
      this.lastSyncReply = Date.now();
      if (this.state !== 'connected') {
        this.state = 'connected';
        this.log(`Collegato a "${this.remoteName}" (${host}).`);
        this.emit('state', 'connected');
      }
    }
  }
  _lost(reason) { this._waitAgain(reason); }
  _waitAgain(reason) {
    if (this.state === 'closed') return;
    this.log(`Il PC si è scollegato (${reason}). Resto in ascolto…`);
    this.state = 'connecting';
    this.emit('state', 'connecting', reason);
  }
}
