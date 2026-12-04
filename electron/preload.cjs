// Espone all'interfaccia un'API UDP minimale (vedi src/core/rtpmidi.js)
const { contextBridge, ipcRenderer } = require('electron');
const listeners = new Set();
ipcRenderer.on('udp-msg', (_e, id, data, host, port) => listeners.forEach((cb) => cb(id, data, host, port)));
let nextL = 1;
const byId = new Map();
contextBridge.exposeInMainWorld('nativeUdp', {
  open: (port) => ipcRenderer.invoke('udp-open', port),
  send: (id, host, port, data) => ipcRenderer.invoke('udp-send', id, host, port, data),
  close: (id) => ipcRenderer.send('udp-close', id),
  addresses: () => ipcRenderer.invoke('udp-ifaces'),
  addListener: (cb) => {
    const k = nextL++;
    byId.set(k, cb); listeners.add(cb);
    return () => { listeners.delete(byId.get(k)); byId.delete(k); };
  },
});
