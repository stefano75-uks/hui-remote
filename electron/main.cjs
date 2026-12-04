// Processo principale Electron (Windows / macOS / Linux desktop)
const { app, BrowserWindow, ipcMain, powerSaveBlocker, Menu, shell } = require('electron');
const path = require('path');
const dgram = require('dgram');
const os = require('os');

const socks = new Map();
let next = 1, win = null;

ipcMain.handle('udp-open', (_e, port) => new Promise((resolve, reject) => {
  const s = dgram.createSocket('udp4'), id = next++;
  s.once('error', (err) => reject(err.message));
  s.bind(port, () => {
    s.removeAllListeners('error');
    s.on('error', () => {});
    s.on('message', (msg, r) => { if (win && !win.isDestroyed()) win.webContents.send('udp-msg', id, new Uint8Array(msg), r.address, r.port); });
    socks.set(id, s);
    resolve({ id, port: s.address().port });
  });
}));
ipcMain.handle('udp-send', (_e, id, host, port, data) => new Promise((resolve, reject) => {
  const s = socks.get(id);
  if (!s) return reject('no socket');
  s.send(Buffer.from(data), port, host, (err) => (err ? reject(err.message) : resolve()));
}));
ipcMain.handle('udp-ifaces', () => Object.values(os.networkInterfaces()).flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address));
ipcMain.on('udp-close', (_e, id) => { const s = socks.get(id); if (s) { socks.delete(id); try { s.close(); } catch {} } });

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 380, minHeight: 600,
    backgroundColor: '#0e1013', title: 'HUI Remote', autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, '..', 'www', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => { win = null; });
}

// Una sola copia dell'app: una seconda copia non potrebbe usare la stessa porta di ascolto
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  powerSaveBlocker.start('prevent-display-sleep');
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => {
  socks.forEach((s) => { try { s.close(); } catch {} });
  app.quit();
});
