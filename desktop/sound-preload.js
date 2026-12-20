// Preload of the hidden sound window: the only way in is the main process's messages, and the only
// way out is answering them.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('soundHost', {
  onMessage: (cb) => ipcRenderer.on('sound', (_e, msg) => cb(msg)),
  reply: (msg) => ipcRenderer.send('sound:reply', msg),
});
