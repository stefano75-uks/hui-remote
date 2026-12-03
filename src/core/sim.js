
/*
 * Simulatore di Pro Tools (lato host HUI) per provare l'app senza Pro Tools.
 * Riceve i byte che la superficie invia e risponde con messaggi HUI realistici.
 */
import { MidiParser } from './hui.js';

const TRACKS = ['Kick', 'Snr', 'HH', 'OH L', 'OH R', 'Bass', 'Gtr1', 'Gtr2', 'Keys', 'Pad', 'Vox', 'BVox', 'FX', 'Rev', 'Dly', 'Mstr'];

export class SimHost {
  constructor(unit, index) {
    this.unit = unit;
    this.index = index;
    this.bank = 0;
    this.playing = false;
    this.frames = 0;
    this.faders = Array(16).fill(12000);
    this.pans = Array(16).fill(6);
    this.leds = {};
    this.zone = null;
    this.parser = new MidiParser((m) => this.onMsg(m));
    this._t = [setInterval(() => this.out([0x90, 0, 0]), 1000), setInterval(() => this.tick(), 50)];
    setTimeout(() => this.refreshAll(), 300);
  }
  destroy() { this._t.forEach(clearInterval); }
  receive(bytes) { this.parser.feed(bytes); }
  out(bytes) { setTimeout(() => this.unit.feed(bytes), 0); }

  led(z, p, on) {
    const m = this.leds[z] || 0;
    this.leds[z] = on ? m | (1 << p) : m & ~(1 << p);
    this.out([0xb0, 0x0c, z, 0xb0, 0x2c, (on ? 0x40 : 0) | p]);
  }
  isOn(z, p) { return !!((this.leds[z] || 0) & (1 << p)); }
  radio(z, p, ports) { ports.forEach((q) => this.led(z, q, q === p)); }

  sysex(cmd, data) { this.out([0xf0, 0x00, 0x00, 0x66, 0x05, 0x00, cmd, ...data, 0xf7]); }
  text(s, n) { return [...s.padEnd(n).slice(0, n)].map((c) => c.charCodeAt(0)); }
  track(ch) { return this.index * 8 + this.bank + ch; }

  refreshAll() {
    for (let ch = 0; ch < 8; ch++) {
      const t = this.track(ch);
      this.sysex(0x10, [ch, ...this.text(TRACKS[t % TRACKS.length], 4)]);
      this.sendFader(ch);
      this.out([0xb0, 0x10 + ch, this.pans[t % 16]]);
    }
    this.radio(0x0b, 2, [0, 1, 2, 3, 4, 5, 6, 7]);
    this.led(0x16, 2, true);
    this.radio(0x18, 2, [0, 1, 2, 3, 4, 5]);
    this.display('MODALITA DEMO', `Banco ${this.bank + 1}-${this.bank + 8}`);
    this.sendTc();
  }
  display(l1, l2) {
    const a = this.text(l1, 40), b = this.text(l2, 40), data = [];
    for (let z = 0; z < 8; z++) data.push(z, ...(z < 4 ? a : b).slice((z % 4) * 10, (z % 4) * 10 + 10));
    this.sysex(0x12, data);
  }
  sendFader(ch) {
    const v = this.faders[this.track(ch) % 16];
    this.out([0xb0, ch, v >> 7, 0xb0, 0x20 + ch, v & 0x7f]);
  }
  sendTc() {
    // Bars|Beats: BBB|B|TTT -> cifre da destra
    const ticksPerBeat = 960, beat = Math.floor(this.frames / 12), tick = (this.frames % 12) * 80;
    const bar = Math.floor(beat / 4) + 1, b = (beat % 4) + 1;
    const s = String(bar).padStart(3, ' ') + b + String(tick % ticksPerBeat).padStart(3, '0');
    const digits = [...s].reverse().map((c, i) => (c === ' ' ? 0x0a : +c) | (i === 3 || i === 4 ? 0x10 : 0));
    this.sysex(0x11, digits);
  }

  onMsg(m) {
    if (m[0] === 0x90) return; // risposta ping
    if (m[0] === 0xb0 && m[1] === 0x0f) { this.zone = m[2]; return; }
    if (m[0] === 0xb0 && m[1] === 0x2f) {
      const p = m[2] & 0x0f, down = !!(m[2] & 0x40);
      this.button(this.zone, p, down);
      return;
    }
    if (m[0] === 0xb0 && m[1] < 8) { this._hi = m[2]; return; }
    if (m[0] === 0xb0 && m[1] >= 0x20 && m[1] < 0x28) {
      this.faders[this.track(m[1] - 0x20) % 16] = (this._hi << 7) | m[2];
      return;
    }
    if (m[0] === 0xb0 && m[1] >= 0x40 && m[1] < 0x48) {
      const ch = m[1] - 0x40, d = m[2] & 0x40 ? m[2] & 0x3f : -(m[2] & 0x3f), t = this.track(ch) % 16;
      this.pans[t] = Math.max(1, Math.min(11, this.pans[t] + Math.sign(d)));
      this.out([0xb0, 0x10 + ch, this.pans[t]]);
      return;
    }
    if (m[0] === 0xb0 && m[1] === 0x0d) {
      const d = m[2] & 0x40 ? m[2] & 0x3f : -(m[2] & 0x3f);
      this.frames = Math.max(0, this.frames + d * 3);
      this.sendTc();
    }
  }

  button(z, p, down) {
    if (z < 8) {
      if (!down) return;
      if ([1, 2, 3, 7, 6].includes(p)) this.led(z, p, !this.isOn(z, p));
      if (p === 5) { const t = this.track(z) % 16; this.pans[t] = 6; this.out([0xb0, 0x10 + z, 6]); }
      return;
    }
    if (z === 0x08) { this.led(z, p, down); if (down && p === 3) this.display('UNDO', ''); if (down && p === 7) this.display('Sessione salvata', ''); return; }
    if (!down) return;
    switch (z) {
      case 0x0e:
        if (p === 4) { this.playing = true; this.led(z, 4, true); this.led(z, 3, false); }
        if (p === 3) { this.playing = false; this.led(z, 4, false); this.led(z, 3, true); this.led(z, 5, false); }
        if (p === 5) this.led(z, 5, !this.isOn(z, 5));
        if (p === 1) { this.frames = Math.max(0, this.frames - 48); this.sendTc(); }
        if (p === 2) { this.frames += 48; this.sendTc(); }
        break;
      case 0x0f:
        if (p === 0) { this.frames = 0; this.sendTc(); }
        if (p === 1) { this.frames = 12 * 4 * 64; this.sendTc(); }
        if (p >= 2) this.led(z, p, !this.isOn(z, p));
        break;
      case 0x0a: {
        const step = p === 1 || p === 3 ? 8 : 1;
        this.bank = Math.max(0, Math.min(8, this.bank + (p >= 2 ? step : -step)));
        this.refreshAll();
        break;
      }
      case 0x0b: this.radio(z, p, [0, 1, 2, 3, 4, 5, 6, 7]); this.display(`Assign: ${['Output', 'Input', 'Pan', 'Send E', 'Send D', 'Send C', 'Send B', 'Send A'][p]}`, ''); break;
      case 0x18: this.radio(z, p, [0, 1, 2, 3, 4, 5]); break;
      case 0x0d: if (p === 5 || p === 6) this.radio(z, p, [5, 6]); break;
      case 0x09: this.radio(z, p, [0, 1, 2, 3, 4, 5]); break;
      default: this.led(z, p, !this.isOn(z, p));
    }
  }

  tick() {
    if (!this.playing) {
      for (let ch = 0; ch < 8; ch++) this.out([0xa0, ch, 0x00, 0xa0, ch, 0x10]);
      return;
    }
    this.frames++;
    this.sendTc();
    for (let ch = 0; ch < 8; ch++) {
      const t = this.track(ch) % 16, muted = this.isOn(ch, 2);
      const g = muted ? 0 : this.faders[t] / 16383;
      for (let side = 0; side < 2; side++) {
        const lvl = Math.max(0, Math.min(12, Math.round(g * (7 + Math.random() * 6))));
        this.out([0xa0, ch, (side << 4) | lvl]);
      }
    }
  }
}

