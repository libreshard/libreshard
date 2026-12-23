// The only bridge between the panel editor and the main process: these functions and nothing else
// (no Node, no ipcRenderer). The main process answers them only for the editor window.
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('libreshardEditor', {
  init: invoke('editor:init'),
  check: invoke('editor:check'),
  setDirty: invoke('editor:dirty'),
  save: invoke('editor:save'),
  addImage: invoke('editor:add-image'),
  close: invoke('editor:close'),
  openApps: invoke('editor:open-apps'),
  openPick: invoke('editor:open-pick'),
  sounds: invoke('editor:sounds'),
  addSounds: invoke('editor:sound-add'),
  playSound: invoke('editor:sound-play'),
  connectorState: invoke('editor:connector-state'),
  audioApps: invoke('editor:audio-apps'),
  audioOutputs: invoke('editor:audio-outputs'),
  midiPorts: invoke('editor:midi-ports'),
});
