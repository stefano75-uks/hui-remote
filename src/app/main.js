import { HuiUnit } from '../core/hui.js';
import { SimHost } from '../core/sim.js';
import { RtpMidiSession, RtpMidiListener } from '../core/rtpmidi.js';
import { getUdp, keepScreenOn, localAddresses } from './udp.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ICONS = {
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="5.5" y="5.5" width="13" height="13" rx="1.5"/></svg>',
  rec: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.5"/></svg>',
  rew: '<svg viewBox="0 0 24 24"><path d="M11.5 6v12L3 12zM21 6v12l-8.5-6z"/></svg>',
  ff: '<svg viewBox="0 0 24 24"><path d="M12.5 6v12L21 12zM3 6v12l8.5-6z"/></svg>',
  rtz: '<svg viewBox="0 0 24 24"><rect x="4" y="5.5" width="3" height="13"/><path d="M20 5.5v13L8.5 12z"/></svg>',
  loop: '<svg viewBox="0 0 24 24"><path d="M7 7h10l-2.5-2.5L16 3l5 5-5 5-1.5-1.5L17 9H7a3 3 0 0 0-3 3H2a5 5 0 0 1 5-5zm10 10H7l2.5 2.5L8 21l-5-5 5-5 1.5 1.5L7 15h10a3 3 0 0 0 3-3h2a5 5 0 0 1-5 5z"/></svg>',
};
$$('[data-ico]').forEach((el) => (el.innerHTML = ICONS[el.dataset.ico]));

// ------------------------------------------------ configurazione
const DEFAULTS = { mode: 'net', role: 'listen', lport: '5006', host: '', ports: '5004', units: 1, invert: false, auto: true };
const store = {
  get() { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('huicfg') || '{}') }; } catch { return { ...DEFAULTS }; } },
  set(c) { try { localStorage.setItem('huicfg', JSON.stringify(c)); } catch {} },
};
const S = { units: [], leds: [], online: [], sess: [] };
let conn = { units: [], sessions: [], sims: [], retry: [], cfg: null, gen: 0 };

function setStatus(txt, cls) { $('#status').textContent = txt; $('#dot').className = 'dot ' + cls; }
function log(t) { $('#connlog').textContent = t; diag(t); }
const DIAG = [];
function diag(t) {
  const d = new Date(), ts = d.toTimeString().slice(0, 8);
  DIAG.push(`${ts}  ${t}`);
  while (DIAG.length > 60) DIAG.shift();
  const el = $('#diag'); if (el) { el.textContent = DIAG.join('\n'); el.scrollTop = el.scrollHeight; }
}
function platformName() {
  if (window.nativeUdp) return 'Windows/desktop (Electron)';
  try { if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) return 'Android'; } catch {}
  return 'browser';
}
function updateOnline() {
  const cfg = conn.cfg;
  let txt, cls, banner = '';
  if (!cfg) { txt = 'non connesso'; cls = 'bad'; banner = 'Non connesso a Pro Tools.'; }
  else if (cfg.mode === 'demo') { txt = 'Demo'; cls = 'ok'; }
  else if (S.sess[0] !== 'connected') {
    const connecting = S.sess[0] === 'connecting' || S.sess[0] === undefined;
    txt = connecting ? (cfg.role === 'listen' ? 'in attesa del PC (rtpMIDI › Connect)…' : `connessione a ${cfg.host}…`) : 'rete MIDI non raggiungibile';
    cls = connecting ? 'warn' : 'bad';
    banner = connecting ? '' : `Sessione di rete MIDI non raggiungibile su ${cfg.host}. Riprovo…`;
  } else if (!S.online[0]) {
    txt = 'rete OK · Pro Tools offline'; cls = 'warn';
    banner = 'Rete MIDI collegata ma Pro Tools non risponde: in Setup › Periferiche › Controller MIDI scegli tipo HUI e la sessione di rete.';
  } else { txt = 'Pro Tools connesso'; cls = 'ok'; }
  setStatus(txt, cls);
  $('#banner').innerHTML = banner ? esc(banner) + '<span class="lnk" id="bannerset">Impostazioni</span>' : '';
  $('#banner').classList.toggle('show', !!banner);
  const bs = $('#bannerset'); if (bs) bs.onclick = openSettings;
}

// "send" locale: i comandi dell'interfaccia vanno direttamente alle unità HUI
function send(o) {
  const u = conn.units[o.u | 0];
  if (!u) return;
  switch (o.t) {
    case 'btn': u.button(o.z | 0, o.p | 0, !!o.down); break;
    case 'touch': u.touch(o.ch | 0, !!o.on); break;
    case 'fader': u.fader(o.ch | 0, +o.v || 0); break;
    case 'vpot': u.vpot(o.ch | 0, +o.d || 0); break;
    case 'jog': u.jog(+o.d || 0); break;
  }
}

function stopConnection() {
  conn.gen++;
  conn.retry.forEach(clearTimeout);
  conn.sessions.forEach((s) => s && s.disconnect());
  conn.sims.forEach((s) => s.destroy());
  conn.units.forEach((u) => u.destroy());
  conn = { units: [], sessions: [], sims: [], retry: [], cfg: null, gen: conn.gen };
  S.online = []; S.sess = [];
}

function startConnection(cfg) {
  stopConnection();
  const gen = conn.gen;
  const demo = cfg.mode === 'demo';
  document.body.classList.toggle('demo', demo);
  const listen = !demo && cfg.role === 'listen';
  document.body.classList.toggle('listen', listen);
  const ports = demo
    ? Array.from({ length: +cfg.units || 1 }, () => 0)
    : listen ? [+cfg.lport || 5006]
    : String(cfg.ports || '5004').split(/[,; ]+/).map(Number).filter((p) => p > 0 && p < 65535).slice(0, 4);
  if (!ports.length) ports.push(5004);
  diag(`Avvio: modalità ${demo ? 'Demo' : listen ? 'Pro Tools, in ascolto (il PC si collega)' : 'Pro Tools, l\'app si collega'} · ${demo ? '' : listen ? `porta ${ports[0]} · ` : `host ${cfg.host} · porte ${ports.join(',')} · `}piattaforma ${platformName()}`);
  const udp = demo ? null : getUdp();
  if (!demo && !udp) { log('Questa versione (browser) supporta solo la modalità Demo.'); updateOnline(); return; }
  if (!demo && !listen && !/^\d{1,3}(\.\d{1,3}){3}$/.test(cfg.host)) { log("Inserisci l'indirizzo IP del computer (es. 192.168.1.20)."); updateOnline(); openSettings(); return; }
  conn.cfg = cfg;

  ports.forEach((port, i) => {
    let target = null;
    const unit = new HuiUnit(i, (b) => target && target(b), { invertEncoders: cfg.invert });
    conn.units.push(unit);
    wireUnit(unit, i);
    if (demo) {
      const sim = new SimHost(unit, i);
      conn.sims.push(sim);
      target = (b) => sim.receive(b);
      S.sess[i] = 'connected';
      return;
    }
    const retry = (fn) => { conn.retry[i] = setTimeout(fn, 3000); };
    const open = async () => {
      if (gen !== conn.gen) return;
      const s = listen
        ? new RtpMidiListener(udp, { listenPort: port, name: 'HUI Remote' })
        : new RtpMidiSession(udp, { host: cfg.host, port, name: `HUI Remote ${i + 1}` });
      conn.sessions[i] = s;
      target = (b) => s.send(b);
      s.on('midi', (m) => unit.feed(m));
      s.on('log', (t) => diag(`[Banco ${i + 1}] ${t}`));
      s.on('state', (st, why) => {
        if (gen !== conn.gen) return;
        S.sess[i] = st;
        if (st === 'closed' && why) { S.online[i] = false; log(`Banco ${i + 1}: ${why}. Riprovo…`); retry(open); }
        if (st === 'connected') log(`Banco ${i + 1}: collegato a "${s.remoteName || 'sessione'}" (${cfg.host}:${port})`);
        updateOnline();
      });
      try { await s.connect(); }
      catch (e) {
        if (gen !== conn.gen) return;
        s.disconnect();
        S.sess[i] = 'closed';
        log(`Banco ${i + 1}: ${e.message}. Riprovo tra 3 s…`);
        updateOnline();
        retry(open);
      }
    };
    open();
  });
  S.units = conn.units.map((u) => u.snapshot());
  S.leds = conn.units.map(() => ({}));
  LEDREG.forEach((els) => els.forEach((el) => el.classList.remove('on')));
  buildStrips();
  setTc(''); setDisp(['', '']); updateTcMode(); updateOnline();
}

function wireUnit(u, i) {
  u.on('online', (on) => { S.online[i] = on; diag(`[Banco ${i + 1}] Pro Tools (HUI) ${on ? 'risponde: CONNESSO' : 'non risponde più'}`); updateOnline(); });
  u.on('led', (z, p, on) => setLed(i, z, p, on));
  u.on('fader', (ch, v) => setFader(i, ch, v));
  u.on('vpot', (ch, v) => { if (ch < 8) setVpot(i, ch, v); });
  u.on('name', (ch, s) => { const r = strips[`${i}-${ch}`]; if (r) r.name.textContent = s; });
  u.on('meter', (ch, side, lvl) => setMeter(i, ch, side, lvl));
  u.on('tc', (s) => { if (i === 0) setTc(s); });
  u.on('display', (lines) => { if (i === 0) setDisp(lines); });
}

// ------------------------------------------------ registro LED
const LEDREG = new Map();
const key = (u, z, p) => `${u}:${z}:${p}`;
function regLed(u, z, p, el) { const k = key(u, z, p); if (!LEDREG.has(k)) LEDREG.set(k, []); LEDREG.get(k).push(el); }
function setLed(u, z, p, on) {
  S.leds[u] = S.leds[u] || {};
  const m = S.leds[u][z] || 0;
  S.leds[u][z] = on ? m | (1 << p) : m & ~(1 << p);
  (LEDREG.get(key(u, z, p)) || []).forEach((el) => el.classList.toggle('on', on));
  if (u === 0 && z === 0x0e && p === 5) $('#recind').classList.toggle('on', on);
  if (u === 0 && z === 0x16) updateTcMode();
  if (z < 8 && p === 1) { const s = $(`#strip-${u}-${z}`); if (s) s.classList.toggle('selected', on); }
}
function ledOn(u, z, p) { return !!(((S.leds[u] || {})[z] || 0) & (1 << p)); }
function updateTcMode() {
  const m = ledOn(0, 0x16, 0) ? 'TIMECODE' : ledOn(0, 0x16, 1) ? 'FEET' : ledOn(0, 0x16, 2) ? 'BARS|BEATS' : 'MIN:SEC';
  $('#tcmode').textContent = m + (ledOn(0, 0x16, 3) ? ' · RUDE SOLO' : '');
}

const haptic = () => { try { navigator.vibrate && navigator.vibrate(8); } catch {} };

function bindBtn(el) {
  const u = +(el.dataset.u || 0), z = parseInt(el.dataset.z), p = +el.dataset.p, latch = 'latch' in el.dataset;
  regLed(u, z, p, el);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    haptic();
    if (latch) {
      const down = !el.classList.contains('held');
      $$(`[data-latch][data-z="${el.dataset.z}"][data-p="${p}"]`).forEach((x) => x.classList.toggle('held', down));
      send({ t: 'btn', u, z, p, down });
      return;
    }
    try { el.setPointerCapture(e.pointerId); } catch {}
    el.classList.add('pressed');
    send({ t: 'btn', u, z, p, down: true });
  });
  const up = () => { if (latch || !el.classList.contains('pressed')) return; el.classList.remove('pressed'); send({ t: 'btn', u, z, p, down: false }); };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
}
$$('[data-z]').forEach(bindBtn);

// ------------------------------------------------ tabs / LCD
$$('#tabs button').forEach((b) => b.addEventListener('click', () => {
  $$('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
  $$('main section').forEach((s) => s.classList.toggle('active', s.id === 'sec-' + b.dataset.tab));
  try { localStorage.setItem('pttab', b.dataset.tab); } catch {}
  if (b.dataset.tab === 'mixer') layoutFaders();
}));
try { const t = localStorage.getItem('pttab'); if (t) $(`#tabs [data-tab="${t}"]`)?.click(); } catch {}
$('#lcdbtn').onclick = () => { $('#lcd').classList.toggle('show'); $('#lcdbtn').classList.toggle('on'); };

// ------------------------------------------------ mixer strips
const FMAX = 16383;
const strips = {}; // `${u}-${ch}` -> refs

function knobSvg() {
  let ticks = '';
  for (let i = 0; i < 11; i++) {
    const a = (-135 + i * 27) * Math.PI / 180, x = 26 + Math.sin(a) * 23, y = 26 - Math.cos(a) * 23;
    ticks += `<circle class="t" data-i="${i + 1}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.2" fill="#333a45"/>`;
  }
  return `<svg viewBox="0 0 52 52">${ticks}<circle cx="26" cy="26" r="15" fill="#2a3039" stroke="#3a414d"/><line class="ptr" x1="26" y1="26" x2="26" y2="13" stroke="#e7e9ee" stroke-width="2.5" stroke-linecap="round"/></svg>`;
}

function buildStrips() {
  const box = $('#strips');
  box.innerHTML = '';
  S.units.forEach((unit, u) => {
    for (let ch = 0; ch < 8; ch++) {
      const el = document.createElement('div');
      el.className = 'strip' + (u > 0 && ch === 0 ? ' unitsep' : '');
      el.id = `strip-${u}-${ch}`;
      el.innerHTML = `
        <div class="sname">${esc(unit.names[ch])}</div>
        <div class="knob">${knobSvg()}</div>
        <div class="sb">
          <button class="b rdy" data-u="${u}" data-z="${ch}" data-p="7">REC</button>
          <button class="b ins" data-u="${u}" data-z="${ch}" data-p="6">INS</button>
          <button class="b solo" data-u="${u}" data-z="${ch}" data-p="3">S</button>
          <button class="b mute" data-u="${u}" data-z="${ch}" data-p="2">M</button>
        </div>
        <div class="fwrap"><div class="meters"><i><b></b></i><i><b></b></i></div><div class="ftrack"><div class="fcap"></div></div></div>
        <div class="sb">
          <button class="b sel" data-u="${u}" data-z="${ch}" data-p="1">SEL</button>
          <button class="b" data-u="${u}" data-z="${ch}" data-p="4">AUTO</button>
        </div>`;
      box.appendChild(el);
      $$('[data-z]', el).forEach(bindBtn);
      const r = {
        el, name: $('.sname', el), track: $('.ftrack', el), cap: $('.fcap', el),
        meters: $$('.meters b', el), knob: $('.knob', el), ptr: $('.ptr', el), ticks: $$('.t', el),
        value: unit.faders[ch], touching: false,
      };
      strips[`${u}-${ch}`] = r;
      bindFader(r, u, ch);
      bindKnob(r, u, ch);
      setVpot(u, ch, unit.vpots[ch]);
      unit.meters[ch].forEach((l, s) => setMeter(u, ch, s, l));
    }
  });
  layoutFaders();
}
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function layoutFaders() {
  Object.values(strips).forEach((r) => {
    const h = r.track.clientHeight;
    if (!h) return;
    if (!r.ticksDrawn) {
      for (let i = 0; i <= 10; i++) { const t = document.createElement('div'); t.className = 'tick'; t.style.top = `${14 + (h - 28) * i / 10}px`; r.track.prepend(t); }
      r.ticksDrawn = true;
    }
    r.meters.forEach((m) => m.style.setProperty('--mh', m.parentElement.clientHeight + 'px'));
    drawFader(r);
  });
}
addEventListener('resize', layoutFaders);

function drawFader(r) {
  const h = r.track.clientHeight - 28;
  r.cap.style.top = `${h - (r.value / FMAX) * h}px`;
}

function bindFader(r, u, ch) {
  let lastY = 0, pending = false;
  const flush = () => { pending = false; send({ t: 'fader', u, ch, v: Math.round(r.value) }); };
  r.track.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    r.track.setPointerCapture(e.pointerId);
    r.touching = true; r.track.classList.add('touch'); lastY = e.clientY;
    send({ t: 'touch', u, ch, on: true }); haptic();
  });
  r.track.addEventListener('pointermove', (e) => {
    if (!r.touching) return;
    const h = r.track.clientHeight - 28, fine = ledOn(0, 0x08, 4) ? 0.25 : 1;
    r.value = Math.max(0, Math.min(FMAX, r.value - ((e.clientY - lastY) / h) * FMAX * fine));
    lastY = e.clientY;
    drawFader(r);
    if (!pending) { pending = true; requestAnimationFrame(flush); }
  });
  const end = () => { if (!r.touching) return; r.touching = false; r.track.classList.remove('touch'); send({ t: 'touch', u, ch, on: false }); };
  r.track.addEventListener('pointerup', end);
  r.track.addEventListener('pointercancel', end);
}

function bindKnob(r, u, ch) {
  let lastY = 0, acc = 0, down = false, moved = false;
  r.knob.addEventListener('pointerdown', (e) => {
    e.preventDefault(); r.knob.setPointerCapture(e.pointerId);
    down = true; moved = false; acc = 0; lastY = e.clientY;
  });
  r.knob.addEventListener('pointermove', (e) => {
    if (!down) return;
    acc += lastY - e.clientY; lastY = e.clientY;
    const steps = Math.trunc(acc / 6);
    if (steps) { acc -= steps * 6; moved = true; send({ t: 'vpot', u, ch, d: steps }); }
  });
  r.knob.addEventListener('pointerup', () => {
    if (down && !moved) { send({ t: 'btn', u, z: ch, p: 5, down: true }); setTimeout(() => send({ t: 'btn', u, z: ch, p: 5, down: false }), 60); haptic(); }
    down = false;
  });
  r.knob.addEventListener('pointercancel', () => { down = false; });
}

function setVpot(u, ch, v) {
  const r = strips[`${u}-${ch}`]; if (!r) return;
  const pos = v & 0x0f, mode = (v >> 4) & 3;
  r.ticks.forEach((t) => {
    const i = +t.dataset.i;
    let lit = false;
    if (pos) {
      if (mode === 0) lit = i === pos;
      else if (mode === 1) lit = pos >= 6 ? i >= 6 && i <= pos : i <= 6 && i >= pos;
      else if (mode === 2) lit = i <= pos;
      else lit = Math.abs(i - 6) <= Math.abs(pos - 6);
    }
    t.setAttribute('fill', lit ? '#3aa0ff' : '#333a45');
  });
  const ang = pos ? -135 + (pos - 1) * 27 : 0;
  r.ptr.setAttribute('transform', `rotate(${ang} 26 26)`);
}
function setMeter(u, ch, side, lvl) {
  const r = strips[`${u}-${ch}`]; if (!r) return;
  r.meters[side].style.height = `${Math.min(12, lvl) / 12 * 100}%`;
}
function setFader(u, ch, v) {
  const r = strips[`${u}-${ch}`]; if (!r || r.touching) return;
  r.value = v; drawFader(r);
}

// ------------------------------------------------ jog wheel
(() => {
  const jog = $('#jog'), mark = $('.mark', jog);
  let down = false, lastA = 0, acc = 0, rot = 0;
  const ang = (e) => { const b = jog.getBoundingClientRect(); return Math.atan2(e.clientY - (b.top + b.height / 2), e.clientX - (b.left + b.width / 2)) * 180 / Math.PI; };
  jog.addEventListener('pointerdown', (e) => { e.preventDefault(); jog.setPointerCapture(e.pointerId); down = true; lastA = ang(e); });
  jog.addEventListener('pointermove', (e) => {
    if (!down) return;
    let a = ang(e), d = a - lastA; lastA = a;
    if (d > 180) d -= 360; if (d < -180) d += 360;
    acc += d; rot += d;
    jog.style.transform = `rotate(${rot}deg)`;
    const steps = Math.trunc(acc / 12);
    if (steps) { acc -= steps * 12; send({ t: 'jog', d: steps }); }
  });
  const end = () => { down = false; };
  jog.addEventListener('pointerup', end); jog.addEventListener('pointercancel', end);
})();


// ------------------------------------------------ display
function setTc(s) { $('#tc').textContent = s && s.trim() ? s : '--:--:--:--'; }
function setDisp(lines) { $('#lcd').textContent = (lines || []).join('\n'); }

// ------------------------------------------------ impostazioni
function openSettings() {
  $$('#tabs button').forEach((x) => x.classList.remove('active'));
  $$('main section').forEach((s) => s.classList.toggle('active', s.id === 'sec-settings'));
}
$('#setbtn').onclick = openSettings;
function fillForm(c) {
  $('#cfg-role').value = c.role; $('#cfg-lport').value = c.lport;
  document.body.classList.toggle('listen', c.role === 'listen');
  $('#cfg-mode').value = c.mode; $('#cfg-host').value = c.host; $('#cfg-ports').value = c.ports;
  $('#myport').textContent = c.lport || '5006';
  $('#cfg-units').value = String(c.units); $('#cfg-invert').checked = c.invert; $('#cfg-auto').checked = c.auto;
  document.body.classList.toggle('demo', c.mode === 'demo');
}
function readForm() {
  return {
    role: $('#cfg-role').value, lport: $('#cfg-lport').value.trim() || '5006',
    mode: $('#cfg-mode').value, host: $('#cfg-host').value.trim(), ports: $('#cfg-ports').value.trim() || '5004',
    units: +$('#cfg-units').value, invert: $('#cfg-invert').checked, auto: $('#cfg-auto').checked,
  };
}
$('#cfg-mode').onchange = () => document.body.classList.toggle('demo', $('#cfg-mode').value === 'demo');
$('#cfg-role').onchange = () => document.body.classList.toggle('listen', $('#cfg-role').value === 'listen');
$('#cfg-lport').oninput = () => { $('#myport').textContent = $('#cfg-lport').value.trim() || '5006'; };
localAddresses().then((ips) => {
  $('#myip').textContent = ips.length ? ips.join('  oppure  ') : "l'IP di questo dispositivo (Impostazioni › WiFi)";
  if (ips.length) diag(`IP di questo dispositivo: ${ips.join(', ')}`);
});
$('#btn-connect').addEventListener('click', () => {
  const c = readForm(); store.set(c); startConnection(c);
  if (conn.cfg) $('#tabs [data-tab="transport"]').click();
});
$('#btn-copydiag').addEventListener('click', async () => {
  const txt = DIAG.join('\n');
  try { await navigator.clipboard.writeText(txt); log('Diagnostica copiata negli appunti.'); }
  catch { const r = document.createRange(); r.selectNodeContents($('#diag')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
});
$('#btn-disconnect').addEventListener('click', () => { stopConnection(); buildStrips(); log('Disconnesso.'); updateOnline(); });

// ------------------------------------------------ avvio
keepScreenOn();
const cfg0 = store.get();
fillForm(cfg0);
if (cfg0.auto && (cfg0.mode === 'demo' || cfg0.host)) startConnection(cfg0);
else { updateOnline(); openSettings(); }
