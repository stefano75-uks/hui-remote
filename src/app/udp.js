// Sceglie il trasporto UDP in base alla piattaforma:
//  - Windows (Electron): window.nativeUdp esposto dal preload
//  - Android (Capacitor): plugin nativo "Udp"
//  - browser: nessuno (solo Demo)
import { Capacitor, registerPlugin } from '@capacitor/core';

const b64ToU8 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function u8ToB64(u8) { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); }

let cap = null;
function capUdp() {
  if (cap) return cap;
  const P = registerPlugin('Udp');
  const listeners = new Set();
  P.addListener('message', (e) => { const d = b64ToU8(e.data); listeners.forEach((cb) => cb(e.id, d, e.host, e.port)); });
  cap = {
    open: (port) => P.open({ port }),
    send: (id, host, port, data) => P.send({ id, host, port, data: u8ToB64(data) }),
    close: (id) => { P.close({ id }).catch(() => {}); },
    addListener(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    addresses: () => P.addresses().then((r) => r.addresses || []),
  };
  return cap;
}

export function getUdp() {
  if (window.nativeUdp) return window.nativeUdp;
  if (Capacitor.isNativePlatform()) return capUdp();
  return null;
}

export async function localAddresses() {
  try {
    if (window.nativeUdp && window.nativeUdp.addresses) return await window.nativeUdp.addresses();
    const u = getUdp();
    if (u && u.addresses) return await u.addresses();
  } catch {}
  return [];
}

export function keepScreenOn() {
  // Android: FLAG_KEEP_SCREEN_ON in MainActivity; Windows: powerSaveBlocker nel processo main.
  // Browser: Wake Lock dove disponibile.
  let wl = null;
  const req = async () => { try { if (!wl && navigator.wakeLock) { wl = await navigator.wakeLock.request('screen'); wl.addEventListener('release', () => (wl = null)); } } catch {} };
  document.addEventListener('pointerdown', req, { passive: true });
}
