// Test end-to-end: app core <-> RTP-MIDI <-> finto Pro Tools
import { createNodeUdp } from './node-udp.mjs';
import { startFakeProTools, startFakeInitiator } from './fake-protools.mjs';
import { RtpMidiSession, RtpMidiListener, parseMidiList, buildRtpPacket } from '../src/core/rtpmidi.js';
import { HuiUnit } from '../src/core/hui.js';
import assert from 'node:assert/strict';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// unit test parser: running status, delta time, sysex, Z flag
assert.deepEqual(parseMidiList([0xb0, 0x0c, 0x0e, 0x00, 0x2c, 0x44], false), [[0xb0, 0x0c, 0x0e], [0xb0, 0x2c, 0x44]]);
assert.deepEqual(parseMidiList([0x05, 0x90, 0, 0], true), [[0x90, 0, 0]]);
assert.deepEqual(parseMidiList([0xf0, 1, 2, 0xf7, 0x81, 0x00, 0xa0, 1, 0x1c], false), [[0xf0, 1, 2, 0xf7], [0xa0, 1, 0x1c]]);
const long = Array.from({ length: 30 }, (_, i) => [0xb0, i, i]);
const pkt = buildRtpPacket(1, 0, 1, long);
assert.equal(pkt[12] & 0x80, 0x80);
assert.deepEqual(parseMidiList(pkt.subarray(14), false), long);
console.log('parser OK');

const fake = startFakeProTools(15004, () => {});
const udp = createNodeUdp();
const s = new RtpMidiSession(udp, { host: '127.0.0.1', port: 15004 });
const unit = new HuiUnit(0, (b) => s.send(b));
s.on('midi', (m) => unit.feed(m));
await s.connect();
console.log('sessione:', s.state, 'remoto:', s.remoteName);
await sleep(1500);
assert.ok(unit.online, 'ping HUI ricevuto e risposto');
assert.equal(unit.names[0], 'Kick');
console.log('online, nomi:', unit.names.join('|'), 'tc:', unit.timecode());
unit.button(0x0e, 4, true); unit.button(0x0e, 4, false);   // PLAY
await sleep(800);
assert.ok(unit.leds[0x0e] & (1 << 4), 'LED play acceso');
const tc1 = unit.timecode(); await sleep(500); assert.notEqual(unit.timecode(), tc1, 'timecode avanza');
assert.ok(unit.meters.some((m) => m[0] > 0), 'meter attivi');
unit.button(2, 2, true); unit.button(2, 2, false);           // MUTE ch3
await sleep(300);
assert.ok(unit.leds[2] & 4, 'mute ch3 acceso');
console.log('play/mute/meter/timecode OK, tc =', unit.timecode());
s.disconnect(); unit.destroy(); fake.close();
// ---- modalità in ascolto: il "PC" (rtpMIDI) si collega all'app
const udp2 = createNodeUdp();
const L = new RtpMidiListener(udp2, { listenPort: 15106, name: 'HUI Remote' });
const unit2 = new HuiUnit(0, (b) => L.send(b));
L.on('midi', (m) => unit2.feed(m));
await L.connect();
const ini = startFakeInitiator('127.0.0.1', 15106, () => {});
await sleep(2000);
assert.equal(L.state, 'connected', 'listener collegato');
assert.equal(L.remoteName, 'genesis');
assert.ok(unit2.online, 'ping HUI tramite listener');
unit2.button(0x0e, 4, true); unit2.button(0x0e, 4, false);
await sleep(700);
assert.ok(unit2.leds[0x0e] & (1 << 4), 'play via listener');
console.log('modalità in ascolto OK: collegato a', L.remoteName, 'tc', unit2.timecode());
ini.close(); L.disconnect(); unit2.destroy();
console.log('TUTTI I TEST OK');
setTimeout(() => process.exit(0), 200);
