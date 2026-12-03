
/*
 * Implementazione del protocollo HUI (Mackie/Digidesign) lato "superficie di controllo".
 * Pro Tools parla HUI via MIDI: noi ci comportiamo come un'unità HUI hardware
 * (8 canali + sezione trasporto/edit/automazione).
 */
import { Emitter } from './emitter.js';

// ---- Tabella zone/porte dei pulsanti HUI (zone, port) ----
export const ZONES = {
  STRIP: { FADER_TOUCH: 0, SELECT: 1, MUTE: 2, SOLO: 3, AUTO: 4, VSEL: 5, INSERT: 6, REC: 7 }, // zone 0x00-0x07
  KEYS: 0x08,      // 0 ctrl,1 shift,2 editmode,3 undo,4 alt,5 option,6 edittool,7 save
  WINDOW: 0x09,    // 0 mix,1 edit,2 transport,3 mem-loc,4 status,5 alt
  BANK: 0x0a,      // 0 chan<,1 bank<,2 chan>,3 bank>
  ASSIGN1: 0x0b,   // 0 output,1 input,2 pan,3 sendE,4 sendD,5 sendC,6 sendB,7 sendA
  ASSIGN2: 0x0c,   // 0 assign,1 default,2 suspend,3 shift,4 mute,5 bypass,6 recrdyall
  CURSOR: 0x0d,    // 0 down,1 left,2 mode,3 right,4 up,5 scrub,6 shuttle
  TRANSPORT: 0x0e, // 0 talkback,1 rew,2 ffwd,3 stop,4 play,5 rec
  TRANSPORT2: 0x0f,// 0 rtz,1 end,2 online,3 loop,4 quickpunch
  TRANSPORT3: 0x10,// 0 audition,1 pre,2 in,3 out,4 post
  TCMODE: 0x16,    // LED: 0 timecode,1 feet,2 beats,3 rudesolo
  AUTOENABLE: 0x17,
  AUTOMODE: 0x18,  // 0 trim,1 latch,2 read,3 off,4 write,5 touch
  STATUS: 0x19,
  EDIT: 0x1a,
  FKEYS: 0x1b,
};

const SYSEX_HDR = [0xf0, 0x00, 0x00, 0x66, 0x05, 0x00];

/** Parser MIDI a flusso: gestisce running status e SysEx spezzati. */
export class MidiParser {
  constructor(onMessage) { this.cb = onMessage; this.status = 0; this.data = []; this.sysex = null; }
  feed(bytes) {
    for (const b of bytes) {
      if (b >= 0xf8) continue;                         // realtime
      if (b === 0xf0) { this.sysex = [b]; continue; }
      if (this.sysex) {
        if (b & 0x80 && b !== 0xf7) { this.sysex = null; } // sysex interrotto
        else { this.sysex.push(b); if (b === 0xf7) { this.cb(this.sysex); this.sysex = null; } continue; }
      }
      if (b & 0x80) { this.status = b; this.data = []; continue; }
      if (!this.status) continue;
      this.data.push(b);
      const hi = this.status & 0xf0;
      const need = hi === 0xc0 || hi === 0xd0 ? 1 : 2;
      if (this.data.length === need) { this.cb([this.status, ...this.data]); this.data = []; }
    }
  }
}

const hcChar = (c) => (c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : ' ');

export class HuiUnit extends Emitter {
  /**
   * @param {number} index   indice unità (0..3) – ogni unità = 8 canali
   * @param {(bytes:number[])=>void} send  funzione che invia byte MIDI a Pro Tools
   */
  constructor(index, send, opts = {}) {
    super();
    this.index = index;
    this._send = send;
    this.invert = !!opts.invertEncoders;
    this.parser = new MidiParser((m) => this.handle(m));
    this.online = false;
    this.lastPing = 0;
    this.names = Array(8).fill('    ');
    this.faders = Array(8).fill(0);
    this.faderHi = Array(8).fill(0);
    this.touched = Array(8).fill(false);
    this.vpots = Array(12).fill(0);
    this.meters = Array.from({ length: 8 }, () => [0, 0]);
    this.leds = {};          // zone -> bitmask
    this.ledZone = 0;
    this.tcDigits = [];      // indice 0 = cifra più a destra
    this.display = Array(8).fill(' '.repeat(10)); // 2 righe x 40 caratteri, 8 zone da 10
    this.selectAssign = '    ';
    this._wd = setInterval(() => {
      if (this.online && Date.now() - this.lastPing > 3500) { this.online = false; this.emit('online', false); }
    }, 1000);
  }

  feed(bytes) { this.parser.feed(bytes); }

  // ---------------- MIDI da Pro Tools ----------------
  handle(m) {
    const s = m[0];
    if (s === 0x90 && m[1] === 0 && m[2] === 0) {     // ping -> risposta obbligatoria
      this._send([0x90, 0x00, 0x7f]);
      this.lastPing = Date.now();
      if (!this.online) { this.online = true; this.emit('online', true); }
      return;
    }
    if (s === 0xb0) {
      const cc = m[1], v = m[2];
      if (cc === 0x0c) { this.ledZone = v; return; }
      if (cc === 0x2c) {
        const port = v & 0x0f, on = !!(v & 0x40), z = this.ledZone;
        const mask = (this.leds[z] || 0) & ~(1 << port);
        this.leds[z] = on ? mask | (1 << port) : mask;
        this.emit('led', z, port, on);
        return;
      }
      if (cc < 0x08) { this.faderHi[cc] = v; return; }
      if (cc >= 0x20 && cc < 0x28) {
        const ch = cc - 0x20, val = (this.faderHi[ch] << 7) | v;
        this.faders[ch] = val;
        if (!this.touched[ch]) this.emit('fader', ch, val);
        return;
      }
      if (cc >= 0x10 && cc < 0x1c) { this.vpots[cc - 0x10] = v; this.emit('vpot', cc - 0x10, v); }
      return;
    }
    if (s === 0xa0) {                                    // meter: poly aftertouch
      const ch = m[1];
      if (ch < 8) {
        const side = (m[2] >> 4) & 1, lvl = m[2] & 0x0f;
        this.meters[ch][side] = lvl;
        this.emit('meter', ch, side, lvl);
      }
      return;
    }
    if (s === 0xf0) this.handleSysex(m);
  }

  handleSysex(m) {
    for (let i = 1; i < 6; i++) if (m[i] !== SYSEX_HDR[i]) return;
    const cmd = m[6], d = m.slice(7, -1);
    if (cmd === 0x10) {                                  // display canale 4 caratteri
      const ch = d[0], txt = d.slice(1, 5).map(hcChar).join('');
      if (ch < 8) { this.names[ch] = txt; this.emit('name', ch, txt); }
      else if (ch === 8) { this.selectAssign = txt; this.emit('assignText', txt); }
    } else if (cmd === 0x11) {                           // timecode
      d.forEach((v, i) => { this.tcDigits[i] = v; });
      this.emit('tc', this.timecode());
    } else if (cmd === 0x12) {                           // display principale 2x40
      for (let i = 0; i + 11 <= d.length; i += 11) {
        const z = d[i];
        if (z < 8) this.display[z] = d.slice(i + 1, i + 11).map(hcChar).join('');
      }
      this.emit('display', this.displayLines());
    }
  }

  timecode() {
    let out = '';
    for (let i = this.tcDigits.length - 1; i >= 0; i--) {
      const v = this.tcDigits[i];
      if (v === undefined) continue;
      const n = v & 0x0f;
      out += n < 10 ? String(n) : ' ';
      if (v & 0x10 && i > 0) out += ':';
    }
    return out;
  }
  displayLines() { return [this.display.slice(0, 4).join(''), this.display.slice(4, 8).join('')]; }

  // ---------------- Comandi verso Pro Tools ----------------
  button(zone, port, down) {
    this._send([0xb0, 0x0f, zone & 0x7f]);
    this._send([0xb0, 0x2f, (down ? 0x40 : 0x00) | (port & 0x0f)]);
  }
  touch(ch, on) {
    this.touched[ch] = !!on;
    this.button(ch, 0, !!on);
    if (!on) this.emit('fader', ch, this.faders[ch]); // riallinea con il valore reale di PT
  }
  fader(ch, value) {
    const v = Math.max(0, Math.min(16383, Math.round(value)));
    this.faders[ch] = v;
    this._send([0xb0, ch, v >> 7]);
    this._send([0xb0, 0x20 + ch, v & 0x7f]);
  }
  _enc(d) {
    const mag = Math.min(63, Math.abs(Math.round(d)));
    if (!mag) return null;
    return (d > 0) !== this.invert ? 0x40 | mag : mag;
  }
  vpot(ch, delta) { const b = this._enc(delta); if (b !== null) this._send([0xb0, 0x40 + ch, b]); }
  jog(delta) { const b = this._enc(delta); if (b !== null) this._send([0xb0, 0x0d, b]); }

  snapshot() {
    return {
      online: this.online, names: this.names, faders: this.faders, vpots: this.vpots,
      meters: this.meters, leds: this.leds, display: this.displayLines(), assignText: this.selectAssign,
    };
  }
  destroy() { clearInterval(this._wd); }
}

