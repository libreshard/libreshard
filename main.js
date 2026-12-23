const { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, ipcMain, nativeImage, powerMonitor, protocol, safeStorage, screen, session, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const QRCode = require('qrcode');
const { startServer } = require('./server');
const { createResponder } = require('./mdns');
const { Pairing, Devices, RateLimiter } = require('./pairing');
const { ShardStore } = require('./shard-store');
const moved = require('./moved');
const { classifyKeys, validateManifest, httpsUrl, TAGS, MAX_TAGS, cleanTags } = require('./manifest');
const Keycodes = require('./desktop/keycodes');
const { validatePanel, imagesOf, importedImages, imageFile, buildShard, isOwnPanel, copyOfPanel, pickedHere, LIMITS: PANEL_LIMITS } = require('./panel-format');
const zip = require('./zip');
const download = require('./download');
const links = require('./links');
const gallery = require('./gallery');
const streamdeck = require('./streamdeck');
const keys = require('./keys');
const installer = require('./installer');
const focus = require('./focus');
const elevation = require('./focus/elevation');
const { appLabel, isSelfApp } = require('./focus/apps');
const i18n = require('./i18n');
const { labelFor } = require('./shard-settings');
const { conflicts: actionConflicts, bindingKeys, bindingTypes, currentSystem, cleanBinding, cleanHttp, connectorFits, fitsKind } = require('./actions');
const { sendWebRequest, WebSecrets, secretRefs } = require('./http-action');
const { listApps, openTarget } = require('./open-targets');
const { SoundLibrary, checkFile: checkSoundFile, cleanName: cleanSoundName, LIMITS: SOUND_LIMITS } = require('./sounds');
const { createSoundHost } = require('./sound-host');
const { createLiveData, defaultSources } = require('./live');
const { createAudio, createActionStates } = require('./live/audio');
const { createLock } = require('./live/lock');
const { createSystemMidi } = require('./live/midi');
const { createDiscord, createDiscordStore } = require('./live/discord');
const { NAMES: TAP_SOUNDS } = require('./viewer/tap-sounds');
const { spawn } = require('child_process');
const { createHotkeys } = require('./hotkeys');
const { createLog, nullLog, shortId } = require('./log');
const { buildDiagnostics, systemLabel } = require('./diagnostics');
const { watchSessionEnd } = require('./linux-session');
const updates = require('./updates');
const backup = require('./backup');
const { ConnectorStore } = require('./connectors/store');
const { createConnectorHost } = require('./connectors/host');
const { createConnectorHub } = require('./connectors/hub');
const { validateConnector } = require('./connectors/manifest');
const { expandSuggest } = require('./connectors/files');
const { isLoopback, localAddresses } = require('./net');
const { plainSecrets } = require('./connectors/store');

const DEFAULT_PORT = 7878;
const VPN = /tailscale|zerotier|hamachi|vpn|wireguard|openvpn|nord|proton/i;
const VIRTUAL = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|vbox|loopback/i;
const DESKTOP_PAGE = path.join(__dirname, 'desktop', 'index.html');
const DESKTOP_URL = pathToFileURL(DESKTOP_PAGE).href;
const EDITOR_PAGE = path.join(__dirname, 'desktop', 'editor.html');
const EDITOR_URL = pathToFileURL(EDITOR_PAGE).href;
const PREVIEW_URL = pathToFileURL(path.join(__dirname, 'desktop', 'panel-preview.html')).href;
const PANEL_TEMPLATE = path.join(__dirname, 'desktop', 'panel-template');
const SHARD_FILE = /\.(libreshard|zip)$/i;
const PANEL_MIN = { width: 360, height: 280 };
// Windows never makes a window that doesn't activate topmost at Electron's default 'floating' level
// (checked with a game in front, 2026-11-04); an explicit level does
const PANEL_TOP_LEVEL = 'pop-up-menu';

// The only addresses the desktop window can open in the browser ("About"): it names one, never a URL
const LINKS = {
  website: 'https://libreshard.com',
  galleryPublish: 'https://github.com/libreshard/shards#publish-your-shard',
  galleryPublishConnector: 'https://github.com/libreshard/shards#publish-your-connector',
  source: 'https://github.com/libreshard/libreshard',
  security: 'https://libreshard.com/security/',
  license: 'https://github.com/libreshard/libreshard/blob/main/LICENSE',
  download: 'https://libreshard.com/download/',
  aiGuide: 'https://libreshard.com/docs/ai-assistant/',
  donate: 'https://libreshard.com/support/',
  // A correction to a translation: the issue form for it
  translation: 'https://github.com/libreshard/libreshard/issues/new?template=translation.yml',
  // Settings → Discord: making the application in Discord's developer portal, step by step
  discordGuide: 'https://github.com/libreshard/libreshard/blob/main/docs/discord.md',
};
// Links whose page the website also has in Spanish (under /es/)
const LOCALIZED_LINKS = new Set(['aiGuide', 'donate']);
const ISSUE_URL = 'https://github.com/libreshard/libreshard/issues/new';

const dataFile = (name) => path.join(app.getPath('userData'), name);

// Settings in <userData>/config.json, with their defaults and validation
const SETTINGS = {
  port: { default: DEFAULT_PORT, valid: (v) => Number.isInteger(v) && v >= 1024 && v <= 65535 },
  allowPublicNetworks: { default: false, valid: (v) => typeof v === 'boolean' },
  confirmDevices: { default: false, valid: (v) => typeof v === 'boolean' },
  allowAppsFromTablet: { default: true, valid: (v) => typeof v === 'boolean' },
  closeToTray: { default: true, valid: (v) => typeof v === 'boolean' },
  openAtLogin: { default: false, valid: (v) => typeof v === 'boolean' },
  language: { default: 'auto', valid: (v) => v === 'auto' || i18n.languages.includes(v) },
  panelAlwaysOnTop: { default: true, valid: (v) => typeof v === 'boolean' },
  // The This PC panel opens the shard made for the app in front (tablets have their own option)
  panelAutoSwitch: { default: false, valid: (v) => typeof v === 'boolean' },
  // The daily check for a new version (updates.js): the app's only connection outside the network
  checkUpdates: { default: true, valid: (v) => typeof v === 'boolean' },
  // Where sounds play: an output's id from the sound window, '' for the system's default. Local:
  // ids are only good on this PC, so a backup leaves it out
  soundOutput: { default: '', local: true, valid: (v) => typeof v === 'string' && v.length <= 200 },
  // Where MIDI actions go on Windows: a port's name ('' for none). Local, like the sound output
  midiPort: { default: '', local: true, valid: (v) => typeof v === 'string' && v.length <= 100 },
  // The sound on tap: where it plays (nowhere, on the PC or on the tablet), which one (a built-in
  // sound or a library sound's id; a missing one plays "tap") and how loud
  tapSoundWhere: { default: 'none', valid: (v) => ['none', 'pc', 'tablet'].includes(v) },
  tapSound: { default: 'tap', valid: (v) => TAP_SOUNDS.includes(v) || (typeof v === 'string' && /^[0-9a-f]{16}$/.test(v)) },
  tapSoundVolume: { default: 0.6, valid: (v) => typeof v === 'number' && v >= 0 && v <= 1 },
  // A new version the user chose to ignore; its notice doesn't come back, a later version's does
  updateDismissed: { default: null, internal: true, valid: (v) => v === null || !!updates.parseVersion(v) },
  // The one-time "support LibreShard" notice: on how many days shards were used (counted on this PC,
  // never sent anywhere), and whether the user answered it (then it never comes back)
  support: {
    default: { days: 0, lastDay: null, done: false }, internal: true,
    valid: (v) => !!v && typeof v === 'object' && Number.isInteger(v.days) && v.days >= 0 && (v.lastDay === null || typeof v.lastDay === 'string') && typeof v.done === 'boolean',
  },
  // Shards that left the app for the gallery and are still offered in the one-time notice (moved.js);
  // null until the first start of a version that took some out
  moved: { default: null, internal: true, valid: moved.validMoved },
  // This install's random id, which tablets keep to tell it from another LibreShard answering at the
  // same address (server.js, CLOSE.otherPc). Internal, so a backup doesn't carry it to another PC
  pcId: { default: null, internal: true, valid: (v) => v === null || /^[0-9a-f]{32}$/.test(v) },
  // Where the local panel window was last left; saved by the app, never set from the page
  panelBounds: {
    default: null, internal: true,
    valid: (v) => v === null || (!!v && typeof v === 'object' && ['x', 'y', 'width', 'height'].every((k) => Number.isInteger(v[k])) && v.width >= 200 && v.height >= 150),
  },
};

function saveConfig(cfg) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(dataFile('config.json'), JSON.stringify(cfg, null, 2) + '\n');
}

// Missing or invalid values are filled in and saved
function loadConfig() {
  let cfg = {};
  const file = dataFile('config.json');
  if (fs.existsSync(file)) {
    try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { log.warn('config-invalid', { error: e }); }
  }
  let changed = false;
  for (const [key, s] of Object.entries(SETTINGS)) {
    if (!s.valid(cfg[key])) {
      cfg[key] = s.default;
      changed = true;
    }
  }
  if (changed) saveConfig(cfg);
  return cfg;
}

// Real interfaces (no virtual adapters), VPNs last
function lanInterfaces() {
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([name, addrs]) =>
      addrs
        .filter((i) => i.family === 'IPv4' && !i.internal)
        .map((i) => ({ name, address: i.address, netmask: i.netmask, vpn: VPN.test(name) })))
    .sort((a, b) => a.vpn - b.vpn);
}

let win = null;
let server = null;
let log = nullLog; // the log on disk, once this is the running instance (see below)
let pendingFile = null; // a .libreshard opened before the window was ready
let pendingLink = null; // a libreshard:// link opened before the window was ready

// Linux: Chromium encrypts its cookie store with a key kept in the desktop keyring. The panel's web
// page wakes that up, and where the keyring is locked (automatic login) GNOME asks to create one,
// without saying which app wants it. LibreShard keeps no secrets in Chromium's storage (the panel's
// token lives in localStorage, which that key never covers), so the keyring isn't used at all.
// Connector secrets go through safeStorage, which with this store only obscures them: the
// connector's settings say so on Linux (see connectorSecrets).
if (process.platform === 'linux') app.commandLine.appendSwitch('password-store', 'basic');

// Chromium in LibreShard resolves no names: only localhost (the panel loads from it). A connector's
// page has every other way out closed (openConnectorWindow), but a <link rel="dns-prefetch"> still
// made a real DNS query with a name of its choosing, a way to leak data. Every connection the app
// makes outside goes through Node instead (updates.js, download.js, connectors/net.js). This also
// stops IP literals such as 127.0.0.1 in Chromium; localhost still works.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE localhost');
// Each connector's files, served only in its own session (openConnectorWindow)
protocol.registerSchemesAsPrivileged([{ scheme: 'connector', privileges: { standard: true, secure: true } }]);

// A second instance would fail to take the port: it focuses the open window instead, and hands over
// any shard file it was opened with (double-clicking a .libreshard while LibreShard runs)
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  startLog();
  app.on('second-instance', (_e, argv) => {
    showWindow();
    const link = links.linkInArgs(argv);
    if (link) openLink(link);
    else openShardFile(argv.find((a) => SHARD_FILE.test(a)));
  });
  app.on('open-file', (e, file) => { e.preventDefault(); openShardFile(file); }); // macOS
  app.on('open-url', (e, url) => { e.preventDefault(); openLink(url); }); // macOS
  app.whenReady().then(start);
}

// Before quitting, let go of every key a tablet is holding, so nothing stays pressed on the PC
let released = false;
let quitting = false; // set once the app is really quitting, so closing the window doesn't just hide it
app.on('before-quit', (e) => {
  if (!quitting) log.info('quit');
  quitting = true;
  if (released || !server) return;
  e.preventDefault();
  released = true;
  server.releaseAll().catch(() => {}).finally(() => app.quit());
});

// The mouse (pointer.js) must never click LibreShard itself: a shard could press "Allow" on a new
// device or "Approve" on its own review. While one of the app's dialogs (message boxes, file
// pickers) is open, or the window under the pointer is LibreShard's, the server blocks clicks.
// Every dialog goes through Electron's `dialog`, so counting there covers them all (a modal dialog
// also disables its window, which the system then skips when it looks under the pointer).
let openDialogs = 0;
for (const name of ['showMessageBox', 'showOpenDialog', 'showSaveDialog']) {
  const show = dialog[name].bind(dialog);
  dialog[name] = async (...args) => {
    openDialogs++;
    try { return await show(...args); } finally { openDialogs--; }
  };
}
// A window's native handle (HWND, or the X11 window id) as a bigint
function nativeId(w) {
  const b = w.getNativeWindowHandle();
  return b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0));
}
function pointerOverSelf() {
  if (openDialogs > 0) return true;
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible() && !w.isMinimized());
  // The window on top under the pointer, so a LibreShard window behind another app doesn't count
  const over = require('./pointer').overWindows(wins.map(nativeId));
  if (over !== null) return over;
  // Can't tell (no koffi, another system): any of its windows under the pointer, covered or not
  const p = screen.getCursorScreenPoint();
  return wins.some((w) => {
    const b = w.getBounds();
    return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  });
}

// The session or the system is ending (linux-session.js, powerMonitor 'shutdown'): there are only
// a few hundred milliseconds before the desktop goes away, not enough for the normal quit (closing
// windows), and Chromium aborts if it's still running then. Let go of held keys, briefly, and exit.
const QUICK_RELEASE_MS = 100;
let exiting = false;
async function quitNow(reason, details = {}) {
  if (exiting) return; // a normal quit already under way is cut short too
  exiting = true;
  quitting = true;
  released = true;
  log.info('quit', { reason, ...details });
  if (server) await Promise.race([server.releaseAll().catch(() => {}), new Promise((r) => setTimeout(r, QUICK_RELEASE_MS))]);
  app.exit(0);
}

let openShardFile = (file) => { if (file) pendingFile = file; };
let openLink = (url) => { if (url) pendingLink = url; };

// The log on disk, and what the process reports that would otherwise only reach a console nobody
// sees. None of these change how the app behaves: an uncaught exception still ends it (the monitor
// only watches), and Electron only warns about unhandled rejections.
// How connector secrets are kept: encrypted with safeStorage (DPAPI on Windows, the Keychain on
// macOS). On Linux, with the "basic" password store (above), safeStorage only obscures them.
// `available`: safeStorage.isAsyncEncryptionAvailable(), asked once at start.
function connectorSecrets(available) {
  if (!available) return plainSecrets;
  return {
    encrypt: async (text) => 'safe:' + (await safeStorage.encryptStringAsync(text)).toString('base64'),
    decrypt: async (value) => (String(value).startsWith('safe:')
      ? (await safeStorage.decryptStringAsync(Buffer.from(value.slice(5), 'base64'))).result
      : plainSecrets.decrypt(value)),
  };
}

function startLog() {
  log = createLog({ file: path.join(app.getPath('userData'), 'logs', 'libreshard.log'), echo: !app.isPackaged });
  process.on('uncaughtExceptionMonitor', (error, origin) => log.error('uncaught-exception', { origin, error }));
  process.on('unhandledRejection', (error) => log.error('unhandled-rejection', { error: error instanceof Error ? error : String(error) }));
  app.on('render-process-gone', (_e, _wc, d) => log.error('renderer-gone', { reason: d.reason, exitCode: d.exitCode }));
  app.on('child-process-gone', (_e, d) => {
    if (d.reason !== 'clean-exit') log.error('child-process-gone', { type: d.type, name: d.name, reason: d.reason, exitCode: d.exitCode });
  });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// "Open at login": Windows and macOS keep it in the OS; Linux uses an XDG autostart file. LibreShard
// then starts with --hidden (only the tray icon) when there is a tray.
function applyOpenAtLogin(on) {
  const launch = process.env.APPIMAGE || process.execPath;
  const args = app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'];
  if (process.platform === 'linux') {
    const file = path.join(app.getPath('appData'), 'autostart', 'libreshard.desktop');
    if (!on) return fs.rmSync(file, { force: true });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const exec = [launch, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
    fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=LibreShard\nExec=${exec}\nX-GNOME-Autostart-enabled=true\n`);
  } else {
    app.setLoginItemSettings({ openAtLogin: on, path: launch, args });
  }
}

async function start() {
  // Whether LibreShard ran here before (loadConfig writes the file on the first start)
  const existingUser = fs.existsSync(dataFile('config.json'));
  const cfg = loadConfig();
  const started = { port: cfg.port, allowPublicNetworks: cfg.allowPublicNetworks };
  let locale = i18n.pickLocale(cfg.language, app.getLocale());
  let t = i18n.translator(locale);

  const userShards = dataFile('shards');
  fs.mkdirSync(userShards, { recursive: true });
  const rulesFile = dataFile('app-rules.json');
  if (!fs.existsSync(rulesFile)) fs.writeFileSync(rulesFile, '{}\n');

  focus.setLog(log);
  elevation.setLog(log);
  require('./layout').setLog(log);
  require('./text-input').setLog(log);
  require('./pointer').setLog(log);
  // Every tap asks for the app in front (LibreShard itself is never typed into), and the first
  // detection is slow (~400 ms on Windows while the native module warms up): pay it now
  focus.active().catch(() => {});
  log.info('start', {
    version: app.getVersion(), packaged: app.isPackaged,
    os: `${process.platform} ${os.release()} ${process.arch}`,
    session: process.platform === 'linux' ? process.env.XDG_SESSION_TYPE || 'unknown' : undefined,
    electron: process.versions.electron, focus: focus.providerName(), port: cfg.port,
    elevated: process.platform === 'win32' ? elevation.selfElevated() ?? 'unknown' : undefined,
  });

  const devices = new Devices(dataFile('devices.json'), { log });
  const pairing = new Pairing();
  // Connectors: each enabled one runs in its own hidden, sandboxed page (openConnectorWindow, below)
  // and reaches the network only through connectors/net.js, to the destinations its manifest declares
  const encryption = await safeStorage.isAsyncEncryptionAvailable().catch(() => false);
  // Secrets stored without real encryption, for the notice next to them
  const secretsPlain = !encryption || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text');
  const connectorStore = new ConnectorStore({
    dir: dataFile('connectors'),
    bundledDir: path.join(__dirname, 'connectors', 'bundled'),
    stateFile: dataFile('connectors.json'),
    dataDir: dataFile('connector-data'),
    appVersion: app.getVersion(),
    secrets: connectorSecrets(encryption),
  });
  connectorStore.load();
  const store = new ShardStore({
    dirs: [{ dir: path.join(__dirname, 'shards'), bundled: true }, { dir: userShards, bundled: false }],
    installDir: userShards,
    stateFile: dataFile('shards-state.json'),
    rulesFile,
    bindingsFile: dataFile('action-bindings.json'),
    originalsDir: dataFile('panel-originals'),
    appVersion: app.getVersion(),
    watch: true,
    // An action bound to a connector runs only while that connector is installed and on
    hasConnector: (id) => !!connectorStore.get(id)?.enabled,
    log,
  });
  // Sounds for "sound" actions, played in a hidden window (openSoundWindow, below)
  const sounds = new SoundLibrary({ dir: dataFile('sounds') });
  const soundHost = createSoundHost({ open: (h) => openSoundWindow(h), library: sounds, sink: () => cfg.soundOutput, log });
  // LibreShard's own server is never a connector's destination, whatever name or address reaches it
  const isLibreShard = (t) => t.port === cfg.port
    && (t.host === 'localhost' || t.host === '0.0.0.0' || t.host === '::' || isLoopback(t.host) || localAddresses().has(t.host) || localAddresses().has(`[${t.host}]`));
  const connectorHost = createConnectorHost({
    open: (h) => openConnectorWindow(h),
    store: connectorStore,
    deny: isLibreShard,
    isPaused: () => !!server && server.isPaused(),
    log,
  });
  // "Web request" actions: the values of their secret headers, encrypted like connectors' secrets,
  // and the request itself, never to LibreShard's own server
  const webSecrets = new WebSecrets({ file: dataFile('web-secrets.json'), secrets: connectorSecrets(encryption) });
  const webRequest = (http) => sendWebRequest(http, { secret: (ref) => webSecrets.get(ref), deny: isLibreShard });
  // What the server needs of connectors: shards' actions bound to them, and their state for shards
  const connectorHub = createConnectorHub({ store: connectorStore, host: connectorHost });
  // Live data for shards (permissions.state), read only while a tablet's shard watches it
  const liveSources = defaultSources({ focus });
  const liveData = createLiveData({ sources: liveSources, log });
  // The PC's own audio targets (0.8.2): a program's volume, the default output and the microphone,
  // with the state of the actions bound to them, read only while a tablet's shard has one open
  // MIDI output (0.8.2): WinMM to the port in the settings, or LibreShard's own ALSA port
  const midi = createSystemMidi({ portName: () => cfg.midiPort, log });
  // LibreShard's own port (Linux) shows up once some action sends MIDI, so a DAW can connect to it first
  const prepareMidi = () => {
    if (!midi.choosesPort && [...store.entries.values()].some((e) => (e.actions || []).some((a) => a.binding && a.binding.midi))) midi.prepare();
  };
  let audio = null;
  try { audio = createAudio(); } catch (e) { log.warn('audio-unavailable', { error: e }); }
  // Discord (0.8.2): mute and deafen through the user's own application (live/discord.js); connects
  // only once it's set up in Settings → Discord
  const discord = createDiscord({ store: createDiscordStore({ file: dataFile('discord.json'), secrets: connectorSecrets(encryption) }), log });
  discord.start();
  const actionStates = createActionStates({ audio, discord, log });
  // The PC's own targets for value actions: the master volume, set through the same source that
  // reads it, and a program's volume
  const valueTargets = {
    ...(liveSources.volume && liveSources.volume.set ? { volume: (level) => liveSources.volume.set(level) } : {}),
    ...(audio ? { 'app-volume': (level, b) => audio.setAppVolume(b.app.exe, level) } : {}),
  };
  // Triggers: an output, the microphone, locking the PC and MIDI (a note while held: phase 'down', 'up')
  const lock = createLock();
  const triggerTargets = {
    ...(audio ? { 'audio-output': (b) => audio.setOutput(b.device.id), 'mic-mute': () => audio.toggleMic() } : {}),
    ...(lock ? { lock: () => lock.lock() } : {}),
    'discord-mute': () => discord.toggle('mute'),
    'discord-deafen': () => discord.toggle('deaf'),
    midi: (b, phase) => midi.play(b, phase),
  };
  valueTargets.midi = (level, b) => midi.set(b, level);
  if (cfg.pcId === null) {
    cfg.pcId = crypto.randomBytes(16).toString('hex');
    saveConfig(cfg);
  }
  // Shards that used to come with the app: decided once, on the first start of this version
  if (cfg.moved === null) {
    cfg.moved = { pending: moved.firstPending({ existingUser, state: store.state }) };
    saveConfig(cfg);
    if (cfg.moved.pending.length) log.info('shards-moved', { offered: cfg.moved.pending.join(',') });
  }
  let alertAt = 0;

  // Optional confirmation of new devices, as a native dialog over the window. The server aborts
  // `signal` when the tablet gives up or the time runs out, which closes the dialog (as a rejection).
  async function askDevice({ name, ip, signal }) {
    if (!win || signal?.aborted) return false;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.flashFrame(true);
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: [t('dialog.allow'), t('dialog.reject')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      message: t('dialog.confirmDevice.message', { name }),
      detail: t('dialog.confirmDevice.detail', { ip }),
      signal,
    });
    win.flashFrame(false);
    return response === 0 && !signal?.aborted;
  }

  let network = null; // the fixed network name (mdns.js), started below
  const fixedUrl = () => (network?.name() ? `http://${network.name()}:${cfg.port}` : null);

  try {
    server = await startServer({
      port: cfg.port,
      store,
      devices,
      pairing,
      limiter: new RateLimiter(),
      allowPublic: cfg.allowPublicNetworks,
      onAlert: () => { alertAt = Date.now(); push(); },
      onShardOpened: countShardDay,
      confirmPairing: (info) => (cfg.confirmDevices ? askDevice(info) : true),
      allowAppsFromTablet: () => cfg.allowAppsFromTablet,
      autoSwitchLocal: () => cfg.panelAutoSwitch,
      fixedUrl,
      pcId: cfg.pcId,
      language: () => cfg.language,
      appVersion: app.getVersion(),
      // "Open" actions: what the user picked in this window, checked again right before opening
      opener: (open) => openTarget(open, { shell, spawn }),
      webRequest,
      // "Sound" actions: a library sound, by id; pausing the PC silences them all
      player: { play: (id) => soundHost.play(id), tap: (sound, opts) => soundHost.tap(sound, opts), stopAll: () => soundHost.stopAll() },
      tapSound: () => ({ where: cfg.tapSoundWhere, sound: cfg.tapSound, volume: cfg.tapSoundVolume }),
      liveData,
      connectors: connectorHub,
      targets: valueTargets,
      triggers: triggerTargets,
      actionStates,
      isOverSelf: pointerOverSelf,
      log,
    });
  } catch (e) {
    log.error('server-failed', { port: cfg.port, code: e.code, error: e });
    dialog.showErrorBox('LibreShard', e.code === 'EADDRINUSE'
      ? t('dialog.portInUse', { port: cfg.port, file: dataFile('config.json') })
      : t('dialog.serverFailed', { error: e.message }));
    app.quit();
    return;
  }

  if (process.platform === 'linux') {
    // gdbus would outlive a normal quit (closing from the tray) without this
    const stopWatching = watchSessionEnd({ log, onEnd: (manager) => quitNow('session-end', { manager }) });
    process.on('exit', stopWatching);
  }
  powerMonitor.on('shutdown', () => quitNow('shutdown')); // Linux (logind) and macOS

  // QR images only change when the pairing token or the fixed name does. The fixed name's QR
  // (http://libreshard.local:<port>) comes first in the Connect tab; the IP ones are for tablets
  // that can't open it.
  let qrCache = { key: null, list: [], fixed: null };
  async function qrs(token) {
    const fixed = fixedUrl();
    const key = `${token} ${fixed}`;
    if (qrCache.key !== key) {
      const image = (url) => QRCode.toDataURL(`${url}/?pair=${token}`, { margin: 1, width: 180 });
      const list = await Promise.all(lanInterfaces().map(async (i) => {
        const url = `http://${i.address}:${cfg.port}`;
        return { name: i.name, vpn: i.vpn, url, dataUrl: await image(url) };
      }));
      qrCache = { key, list, fixed: fixed ? { url: fixed, dataUrl: await image(fixed) } : null };
    }
    return qrCache;
  }

  // Program icons for the apps editor, read once per executable path
  const icons = new Map();
  async function iconFor(p) {
    if (!p) return null;
    if (!icons.has(p)) {
      icons.set(p, await app.getFileIcon(p, { size: 'normal' }).then((img) => img.toDataURL()).catch(() => null));
    }
    return icons.get(p);
  }
  const withIcons = (apps) => Promise.all(apps.map(async (a) => ({ ...a, icon: await iconFor(a.path) })));

  // For the card of a copy of someone else's panel: the shard and version it was made from, with that
  // shard's name while it's still installed
  function copyOfState(id) {
    const c = store.copiedFromOf(id);
    if (!c) return null;
    return { id: c.id, version: c.version, name: store.entries.get(c.id)?.manifest.name || null };
  }

  // Every key a shard can press now: its declared keys and each action's keys (the user's or the
  // default, a macro's steps included), and whether one of its macros types text
  const shardKeys = (e) => [...new Set([...e.manifest.keys, ...e.actions.flatMap((a) => bindingKeys(a.binding))])];
  const shardRisk = (e) => classifyKeys(shardKeys(e), { types: e.actions.some((a) => bindingTypes(a.binding)) });
  // Actions with their labels in the window's language
  const localActions = (list) => list.map((a) => ({ ...a, label: labelFor(a.label, locale), group: a.group ? labelFor(a.group, locale) : null }));
  // A connector's manifest with its labels in the window's language
  const localSchema = (list) => list.map((item) => ({
    ...item,
    label: labelFor(item.label, locale),
    options: item.options && item.options.map((o) => ({ value: o.value, label: labelFor(o.label, locale) })),
  }));
  const localConnector = (m) => ({
    ...m,
    settings: localSchema(m.settings),
    state: m.state.map((s) => ({ ...s, label: labelFor(s.label, locale) })),
    actions: localActions(m.actions).map((a) => (a.params ? { ...a, params: a.params.map((p) => ({ ...p, label: labelFor(p.label, locale) })) } : a)),
    files: (m.files || []).map((f) => ({ ...f, label: labelFor(f.label, locale), ...(f.description ? { description: labelFor(f.description, locale) } : {}) })),
  });
  // A connector binding as people read it: the connector's name and its action's label
  const connectorLabel = (b) => {
    const m = connectorStore.get(b.connector)?.manifest;
    const a = m && m.actions.find((x) => x.id === b.action);
    return { name: m?.name || b.connector, action: a ? labelFor(a.label, locale) : b.action };
  };
  const hotkeys = createHotkeys({ log });

  async function buildState() {
    const { code, token, expiresAt } = pairing.current();
    const codes = await qrs(token);
    return {
      now: Date.now(),
      version: app.getVersion(),
      platform: process.platform,
      locale,
      strings: i18n.strings(locale),
      languages: i18n.languages,
      machineTranslated: i18n.machine.includes(locale),
      paused: server.isPaused(),
      alertAt,
      restartNeeded: cfg.port !== started.port || cfg.allowPublicNetworks !== started.allowPublicNetworks,
      pairing: { code, expiresAt, qrs: codes.list, fixedQr: codes.fixed },
      devices: devices.all(),
      shards: await Promise.all(store.all().map(async (e) => ({
        id: e.id, name: e.manifest.name, author: e.manifest.author, version: e.manifest.version,
        license: e.manifest.license, url: e.manifest.url, source: store.sourceOf(e.id), gallery: galleryStatus(e),
        icon: e.manifest.icon, description: e.manifest.description, tags: e.manifest.tags || [], keys: e.manifest.keys,
        bundled: e.bundled, linked: e.linked, enabled: e.enabled, apps: e.apps.map(appLabel),
        appEntries: await withIcons(e.apps), customApps: e.customApps, suggestedApps: e.suggestedApps,
        settings: e.settings, favorite: store.isFavorite(e.id), tapSound: store.tapSoundOf(e.id), panel: e.panel,
        ownPanel: e.panel && isOwnPanel(store.sourceOf(e.id)), copyOf: copyOfState(e.id),
        settingsSchema: e.manifest.settings.map((item) => ({
          ...item,
          label: labelFor(item.label, locale),
          options: item.options && item.options.map((o) => ({ value: o.value, label: labelFor(o.label, locale) })),
        })),
        pendingKeys: e.pendingKeys, pendingActions: e.pendingActions, risk: shardRisk(e),
        state: e.manifest.state, pendingState: e.pendingState, pointer: e.manifest.pointer, pendingPointer: e.pendingPointer,
        connectors: e.manifest.connectors, pendingConnectors: e.pendingConnectors,
        actions: e.actions.map((a) => ({
          id: a.id, label: labelFor(a.label, locale), group: a.group ? labelFor(a.group, locale) : null, kind: a.kind,
          default: a.default, binding: a.binding, custom: a.custom, pending: a.pending, unavailable: a.unavailable,
          // A web request whose secret header this PC doesn't have (a backup from another PC)
          lostSecret: !!(a.binding && a.binding.http && a.binding.http.headers.some((x) => x.secret && !webSecrets.has(x.secret))),
          ...(a.kind === 'value' ? (a.options ? { options: true } : { min: a.min, max: a.max, step: a.step }) : {}),
        })),
        conflicts: actionConflicts(e.actions),
      }))),
      detection: focus.providerName(),
      thirdPartyLicenses: hasLicenses,
      update: { ...update, show: !!update.latest && update.newer && update.latest !== cfg.updateDismissed },
      supportAsk: supportAskDue(),
      moved: moved.offered(cfg.moved.pending, (id) => store.entries.has(id)).map(({ id, name, was }) => ({ id, name, was })),
      rejected: store.rejected.map((r) => ({ folder: path.basename(r.root), root: r.root, errors: r.errors })),
      settings: {
        port: cfg.port, allowPublicNetworks: cfg.allowPublicNetworks, confirmDevices: cfg.confirmDevices,
        allowAppsFromTablet: cfg.allowAppsFromTablet, language: cfg.language,
        closeToTray: cfg.closeToTray, openAtLogin: cfg.openAtLogin, panelAlwaysOnTop: cfg.panelAlwaysOnTop, panelAutoSwitch: cfg.panelAutoSwitch,
        checkUpdates: cfg.checkUpdates, soundOutput: cfg.soundOutput, midiPort: cfg.midiPort,
        tapSoundWhere: cfg.tapSoundWhere, tapSound: cfg.tapSound, tapSoundVolume: cfg.tapSoundVolume,
      },
      sounds: { list: sounds.list(), total: sounds.totalBytes(), max: SOUND_LIMITS.totalBytes, fileMax: SOUND_LIMITS.fileBytes, seconds: SOUND_LIMITS.seconds },
      // Connectors, with their status; secrets only say whether they're set
      connectors: connectorStore.all().map((e) => ({
        id: e.id, name: e.manifest.name || e.id, author: e.manifest.author, version: e.manifest.version,
        icon: e.manifest.icon, description: e.manifest.description, license: e.manifest.license, url: e.manifest.url,
        bundled: e.bundled, enabled: e.enabled, source: e.source,
        manifest: localConnector(e.manifest), settings: connectorStore.settingsOf(e.id), files: connectorStore.filesOf(e.id), run: connectorHost.status(e.id),
        gallery: connectorGalleryStatus(e),
      })),
      connectorsRejected: connectorStore.rejected.map((r) => ({ folder: r.folder, root: r.root, errors: r.errors })),
      secretsPlain,
      // Discord: its id and how the connection is, never the secret or tokens
      discord: discord.info(),
    };
  }

  // Sends the whole state to the window, at most once per tick
  let pushTimer = null;
  function push() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(async () => {
      if (win && !win.isDestroyed()) win.webContents.send('state', await buildState());
    }, 30);
  }
  store.on('change', push);
  store.on('settings', push);
  store.on('actions', push);
  // A new MIDI binding (Linux) makes LibreShard's own port appear
  store.on('actions', prepareMidi);
  store.on('change', prepareMidi);
  prepareMidi();
  sounds.on('change', push);
  devices.on('change', push);
  discord.onChange(push);
  pairing.on('change', push);
  // Connectors follow the store: installed, removed, turned on or off, or new settings (they start
  // again with them)
  connectorStore.on('change', () => {
    connectorHost.sync();
    // Shards' actions bound to a connector that came or went, and what their watchers see
    store.connectorsChanged();
    connectorHub.changed();
    push();
  });
  connectorStore.on('settings', (id) => { connectorHost.restart(id); push(); });
  connectorHost.on('change', push);

  // A fixed address for the tablets, http://libreshard.local:<port>, on the same networks as the QRs.
  // VPNs are left out: they don't carry multicast.
  network = createResponder({
    interfaces: () => lanInterfaces().filter((i) => !i.vpn),
    allowPublic: cfg.allowPublicNetworks,
    log,
    onChange: push,
  });
  network.start();

  /* ---------- About: diagnostics and bug reports ---------- */

  const system = () => ({ platform: process.platform, release: os.release(), arch: process.arch, session: process.env.XDG_SESSION_TYPE });
  // Electron's and Chromium's licenses, which electron-builder puts next to the executable
  // (Windows and Linux; macOS keeps them inside the bundle)
  const licensesFile = app.isPackaged && process.platform !== 'darwin' ? path.join(path.dirname(process.execPath), 'LICENSES.chromium.html') : null;
  const hasLicenses = !!licensesFile && fs.existsSync(licensesFile);

  // What a bug report needs, without device names, addresses or network names (see diagnostics.js)
  function diagnostics() {
    const nets = lanInterfaces();
    const all = devices.all();
    return buildDiagnostics({
      version: app.getVersion(), packaged: app.isPackaged, ...system(),
      versions: process.versions, focus: focus.providerName(), elevated: elevation.selfElevated(),
      settings: Object.fromEntries(Object.keys(SETTINGS).filter((k) => !SETTINGS[k].internal).map((k) => [k, cfg[k]])),
      devices: { total: all.length, local: all.some((d) => d.local) },
      networks: { total: nets.length, vpn: nets.filter((n) => n.vpn).length },
      shards: store.all().map((e) => ({
        id: e.id, version: e.manifest.version, bundled: e.bundled, linked: e.linked, enabled: e.enabled,
        pendingKeys: e.pendingKeys.length + e.pendingActions.length, pendingState: e.pendingState.length, pendingPointer: e.pendingPointer,
        pendingConnectors: e.pendingConnectors.length, apps: e.apps.length,
      })),
      rejected: store.rejected.map((r) => path.basename(r.root)),
      log: log.tail(200),
    });
  }

  /* ---------- New versions ---------- */

  // Once a day (the first time a minute after starting) LibreShard asks GitHub for the latest
  // release, unless checkUpdates is off. It only tells: the window shows a notice with a download
  // link. "Check now" asks right away even with the setting off, since the user asked for it.
  const UPDATE_FIRST_MS = 60 * 1000;
  const UPDATE_EVERY_MS = 24 * 60 * 60 * 1000;
  const update = { latest: null, newer: false, checkedAt: null, checking: false, failed: false };
  let galleryCache = null; // the gallery's entries once read: { at, entries } (see "Gallery" below)
  async function checkForUpdates({ manual = false } = {}) {
    if ((!manual && !cfg.checkUpdates) || update.checking) return;
    update.checking = true;
    push();
    try {
      Object.assign(update, await updates.checkLatest({ current: app.getVersion() }), { failed: false });
      log.info('update-check', { latest: update.latest, newer: update.newer, manual });
    } catch (e) {
      update.failed = true;
      log.warn('update-check-failed', { manual, error: e });
    }
    // New versions of shards and connectors from the gallery: its list is read too, but only when the
    // user has installed some (bundled ones and development links never come from it)
    if (store.all().some((e) => !e.bundled && !e.linked) || connectorStore.all().some((e) => !e.bundled)) {
      try { await loadGallery(true); } catch { /* logged as gallery-failed; the cards keep what they knew */ }
    }
    update.checking = false;
    update.checkedAt = Date.now();
    push();
  }
  setTimeout(() => {
    checkForUpdates();
    setInterval(checkForUpdates, UPDATE_EVERY_MS);
  }, UPDATE_FIRST_MS);

  /* ---------- Installing ---------- */

  // Prepared installs waiting for the user's confirmation, by a random id
  const candidates = new Map();
  // link: development mode, where the folder is linked instead of copied
  // fromBackup: the shard comes from an imported backup; `after` runs once the user confirms it
  // `origin`: where the shard comes from (see cleanSource in shard-store.js), saved on install; the
  // review mentions a web address or the gallery
  async function prepareInstall(source, { link = false, fromBackup = false, after = null, origin = null } = {}) {
    if (link && !fs.statSync(source).isDirectory()) throw new Error('Development mode needs a folder');
    const r = await installer.prepare(source, {
      appVersion: app.getVersion(),
      existing: link ? undefined : (id) => store.all().find((e) => e.id === id),
      existingConnector: (id) => connectorStore.get(id),
    });
    if (!r.ok) return { ok: false, errors: r.errors };
    // A connector comes only from a file, a web address or its gallery entry, picked on the PC: not
    // linked, not from a backup and not from a shard's gallery entry (nor a shard from a connector's)
    if (r.kind === 'connector' && (link || fromBackup || (origin?.kind === 'gallery' && !origin.connector))) {
      r.cleanup();
      return { ok: false, errors: [t('connectors.fileOnly')] };
    }
    if (r.kind !== 'connector' && origin?.connector) {
      r.cleanup();
      return { ok: false, errors: [t('gallery.changed')] };
    }
    const id = crypto.randomUUID();
    candidates.set(id, { ...r, link, fromBackup, after, origin });
    if (r.kind === 'connector') {
      return { ok: true, review: { id, kind: 'connector', manifest: localConnector(r.manifest), size: r.size, update: r.update, source: origin, plainSecrets: secretsPlain } };
    }
    return { ok: true, review: { id, kind: 'shard', link, manifest: r.manifest, actions: localActions(r.actions), risk: r.risk, size: r.size, update: r.update, source: origin } };
  }

  openShardFile = async (file) => {
    if (!file || !fs.existsSync(file)) return;
    const r = await prepareInstall(file, { origin: { kind: 'file' } });
    if (r.ok) win.webContents.send('install:review', r.review);
    else dialog.showErrorBox('LibreShard', r.errors.join('\n'));
  };

  /* ---------- IPC: only our own pages may call, and every argument is checked ---------- */

  // Windows paths ignore case, and Chromium writes the drive letter in capitals (C:) even when the
  // app was started from a lowercase c:\ path
  const samePage = (a, b) => typeof a === 'string' && (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  // A channel answers only the main frame of one window showing one page: the desktop page, or the
  // panel editor for its own editor:* channels
  function handleFor(getWindow, url, channel, fn) {
    ipcMain.handle(channel, async (e, ...args) => {
      const w = getWindow();
      if (!w || w.isDestroyed() || e.sender !== w.webContents || !samePage(e.senderFrame?.url, url)) throw new Error('Not allowed');
      try {
        return (await fn(...args)) ?? { ok: true };
      } catch (err) {
        return { ok: false, errors: [err.message] };
      }
    });
  }
  const handle = (channel, fn) => handleFor(() => win, DESKTOP_URL, channel, fn);
  const entry = (id) => {
    const e = store.all().find((x) => x.id === id);
    if (!e) throw new Error('Unknown shard');
    return e;
  };
  const confirmBox = async (message, detail, button) => (await dialog.showMessageBox(win, {
    type: 'warning', buttons: [button, t('action.cancel')], defaultId: 1, cancelId: 1, noLink: true, message, detail,
  })).response === 0;

  handle('state:get', buildState);
  handle('app:pause', async (on) => { await server.setPaused(on === true); updateTray(); push(); });
  handle('panel:open', () => { openPanel(); });
  handle('app:open-path', (kind, p) => {
    if (kind === 'shards') shell.openPath(userShards);
    else if (kind === 'data') shell.openPath(app.getPath('userData'));
    else if (kind === 'shard' && store.rejected.some((r) => r.root === p)) shell.openPath(p);
    else if (kind === 'connectors') { fs.mkdirSync(connectorStore.dir, { recursive: true }); shell.openPath(connectorStore.dir); }
    else if (kind === 'connector' && connectorStore.rejected.some((r) => r.root === p)) shell.openPath(p);
    else if (kind === 'logs') {
      fs.mkdirSync(path.dirname(log.file), { recursive: true });
      shell.openPath(path.dirname(log.file));
    } else if (kind === 'licenses' && hasLicenses) shell.openPath(licensesFile);
  });
  handle('update:check', () => checkForUpdates({ manual: true }));

  // The one-time support notice (desktop window only, never the tablet): after real use, meaning
  // two weeks since the first device was paired and shards opened on five different days. Counted
  // here, locally. Either answer ("Support", "No, thanks") turns it off for good.
  const SUPPORT_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
  const SUPPORT_DAYS = 5;
  function countShardDay() {
    const day = new Date().toISOString().slice(0, 10);
    if (cfg.support.done || cfg.support.lastDay === day) return;
    cfg.support = { ...cfg.support, days: cfg.support.days + 1, lastDay: day };
    saveConfig(cfg);
    if (supportAskDue()) push();
  }
  function supportAskDue() {
    if (cfg.support.done || cfg.support.days < SUPPORT_DAYS) return false;
    const first = Math.min(...devices.all().map((d) => d.createdAt).filter(Number.isFinite));
    return Number.isFinite(first) && Date.now() - first >= SUPPORT_AFTER_MS;
  }
  // The notice about shards that moved to the gallery: "No, thanks" stops offering all of them
  handle('moved:dismiss', () => {
    if (!cfg.moved.pending.length) return;
    log.info('moved-notice', { answer: 'no', offered: cfg.moved.pending.join(',') });
    cfg.moved = { pending: [] };
    saveConfig(cfg);
    push();
  });

  handle('support:done', (opened) => {
    cfg.support = { ...cfg.support, done: true };
    saveConfig(cfg);
    log.info('support-notice', { answer: opened === true ? 'support' : 'no' });
    push();
  });
  handle('update:dismiss', () => {
    if (!update.latest) return;
    cfg.updateDismissed = update.latest;
    saveConfig(cfg);
    log.info('update-dismissed', { version: update.latest });
    push();
  });
  handle('app:open-link', async (kind) => {
    if (!Object.hasOwn(LINKS, kind)) throw new Error('Unknown link');
    const url = LOCALIZED_LINKS.has(kind) && locale === 'es' ? LINKS[kind].replace('libreshard.com/', 'libreshard.com/es/') : LINKS[kind];
    await shell.openExternal(url);
  });
  handle('app:copy-diagnostics', () => {
    clipboard.writeText(diagnostics());
    log.info('diagnostics-copied');
  });
  // The report form gets the version and system in the address; the diagnostics go to the clipboard
  // for the user to paste and read (they would be cut in an address, and nothing is sent unseen)
  handle('app:report-bug', async () => {
    clipboard.writeText(diagnostics());
    const query = new URLSearchParams({ template: 'bug_report.yml', version: app.getVersion(), os: systemLabel(system()) });
    await shell.openExternal(`${ISSUE_URL}?${query}`);
    log.info('bug-report-opened');
  });
  handle('app:restart', () => { app.relaunch(); app.quit(); });

  // One setting changed from Ajustes or by importing a backup, with whatever it has to update live
  function applySetting(key, value) {
    const s = SETTINGS[key];
    if (!s || s.internal || !s.valid(value)) throw new Error('Invalid value');
    cfg[key] = value;
    saveConfig(cfg);
    log.info('setting', { key, value });
    if (key === 'language') {
      locale = i18n.pickLocale(value, app.getLocale());
      t = i18n.translator(locale);
      updateTray();
    }
    if (key === 'openAtLogin') applyOpenAtLogin(value);
    if (key === 'checkUpdates' && value && !update.checkedAt) checkForUpdates();
    if (key === 'panelAlwaysOnTop' && panel) panel.setAlwaysOnTop(value, PANEL_TOP_LEVEL);
    if (key === 'panelAutoSwitch') server.autoSwitchChanged();
    if (key === 'soundOutput') soundHost.setSink(value);
    if (key.startsWith('tapSound')) server.tapSoundChanged();
    push();
  }
  handle('settings:set', applySetting);

  handle('device:rename', (id, name) => {
    if (typeof id !== 'string' || typeof name !== 'string') throw new Error('Invalid device');
    devices.rename(id, name);
  });
  handle('device:remove', async (id) => {
    const d = devices.all().find((x) => x.id === id);
    if (!d) throw new Error('Unknown device');
    if (await confirmBox(t('dialog.removeDevice.message', { name: d.name }), t('dialog.removeDevice.detail'), t('dialog.remove'))) {
      devices.remove(id);
      log.info('device-removed', { device: shortId(id) });
    }
  });

  handle('install:pick', async (kind) => {
    const r = await dialog.showOpenDialog(win, kind === 'folder'
      ? { title: t('dialog.pickFolder'), properties: ['openDirectory'] }
      : { title: t('dialog.pickZip'), properties: ['openFile'], filters: [{ name: t('dialog.zipFilter'), extensions: ['zip', 'libreshard'] }] });
    if (r.canceled || !r.filePaths[0]) return { ok: true };
    return prepareInstall(r.filePaths[0], { origin: { kind: 'file' } });
  });
  handle('install:path', (p, opts) => {
    if (typeof p !== 'string' || !p || !fs.existsSync(p)) throw new Error('File not found');
    return prepareInstall(p, { link: opts?.link === true, origin: { kind: 'file' } });
  });
  // A shard from a web address: downloaded by download.js (public https servers only, 50 MB, 60 s)
  // into a temporary folder, then the usual review. The log keeps only the server's name, since
  // download links often carry tokens.
  const DOWNLOAD_ERRORS = ['badUrl', 'notHttps', 'privateAddress', 'tooManyRedirects', 'httpStatus', 'tooBig', 'timeout', 'network'];
  // A DownloadError as a sentence for the user, logged with the host only
  function explainDownload(e, url, what = 'shard-download-failed') {
    let host;
    try { host = new URL(String(url).trim()).hostname; } catch { /* not a URL */ }
    log.warn(what, { host, error: e.code || e.message, status: e.status, reason: e.reason });
    const code = DOWNLOAD_ERRORS.includes(e.code) ? e.code : 'network';
    return new Error(t('download.error.' + code, { host: e.host || host || '', status: e.status || '' }));
  }
  async function fetchShard(url) {
    const started = Date.now();
    let d;
    try { d = await download.downloadShard(url); } catch (e) { throw explainDownload(e, url); }
    log.info('shard-downloaded', { host: d.host, from: d.finalHost !== d.host ? d.finalHost : undefined, bytes: d.bytes, ms: Date.now() - started });
    return d;
  }
  async function installFromUrl(url) {
    if (typeof url !== 'string' || !url.trim() || url.length > download.LIMITS.maxUrl) throw new Error(t('download.error.badUrl'));
    const d = await fetchShard(url);
    try {
      return await prepareInstall(d.file, { origin: { kind: 'url', host: d.host } });
    } finally {
      d.cleanup();
    }
  }
  handle('install:url', installFromUrl);

  // The gallery (gallery.js): its index is read when the user opens it, kept 10 minutes. A shard
  // from it is installed only if the file is the one its entry pins (sha256 and size) and its
  // manifest has the entry's id and version; then the usual review.
  const GALLERY_TTL_MS = 10 * 60 * 1000;
  async function loadGallery(refresh = false) {
    if (!refresh && galleryCache && Date.now() - galleryCache.at < GALLERY_TTL_MS) return galleryCache.entries;
    const started = Date.now();
    let raw;
    // Development only: a local index instead of libreshard.com's
    const localIndex = !app.isPackaged && process.env.LIBRESHARD_GALLERY_FILE;
    try {
      raw = localIndex ? fs.readFileSync(localIndex, 'utf8') : await download.downloadText(gallery.INDEX_URL);
    } catch (e) {
      throw new Error(t('gallery.unavailable', { reason: explainDownload(e, gallery.INDEX_URL, 'gallery-failed').message }));
    }
    let entries;
    let connectors;
    try {
      const parsed = JSON.parse(raw);
      entries = gallery.cleanIndex(parsed);
      connectors = gallery.cleanConnectors(parsed);
    } catch (e) {
      log.warn('gallery-failed', { error: e.message });
      throw new Error(t(/newer/.test(e.message) ? 'gallery.newerFormat' : 'gallery.invalid'));
    }
    galleryCache = { at: Date.now(), entries, connectors };
    log.info('gallery-fetched', { entries: entries.length, connectors: connectors.length, ms: Date.now() - started, local: localIndex ? true : undefined });
    return entries;
  }
  // The gallery's connectors (0.8.2), from the same list
  async function loadConnectorGallery(refresh = false) {
    await loadGallery(refresh);
    return galleryCache.connectors;
  }
  const installedConnectors = () => connectorStore.all().map((e) => ({
    id: e.id, version: e.manifest.version, author: e.manifest.author, source: e.source, bundled: e.bundled,
  }));
  // The same for an installed connector: { update, needsApp }, { listed } or { gone }
  function connectorGalleryStatus(e) {
    if (!galleryCache || e.bundled) return null;
    const [a] = gallery.annotateConnectors(galleryCache.connectors.filter((x) => x.id === e.id),
      [{ id: e.id, version: e.manifest.version, author: e.manifest.author, source: e.source, bundled: e.bundled }], app.getVersion());
    if (!a || !a.installed.same) return e.source?.kind === 'gallery' ? { gone: true } : null;
    if (!a.update) return { listed: true };
    return { update: a.version, needsApp: a.needsApp ? a.minAppVersion : undefined };
  }
  // What the gallery says about an installed shard, from the last list read (null if none was read
  // yet, or the shard has nothing to do with it): { update, paid, needsApp }, { listed } or { gone }
  // (installed from the gallery, no longer in it)
  function galleryStatus(e) {
    if (!galleryCache || e.bundled || e.linked) return null;
    const source = store.sourceOf(e.id);
    const shard = { id: e.id, version: e.manifest.version, author: e.manifest.author, source };
    const entry = gallery.entryFor(galleryCache.entries, shard);
    if (!entry) return source?.kind === 'gallery' ? { gone: true } : null;
    const [a] = gallery.annotate([entry], [shard], app.getVersion());
    if (!a.update) return { listed: true };
    return { update: entry.version, paid: entry.paid || undefined, needsApp: a.needsApp ? entry.minAppVersion : undefined };
  }
  const installedForGallery = () => store.all().map((e) => ({
    id: e.id, version: e.manifest.version, author: e.manifest.author, source: store.sourceOf(e.id), bundled: e.bundled,
  }));
  handle('gallery:list', async (opts) => {
    const entries = await loadGallery(opts?.refresh === true);
    push(); // the shard cards show what the fresh list says
    return {
      ok: true,
      entries: gallery.annotate(entries, installedForGallery(), app.getVersion()).map((e) => ({ ...e, risk: classifyKeys(e.keys) })),
    };
  });
  async function installFromGallery(id) {
    const entry = (await loadGallery()).find((e) => e.id === id);
    if (!entry) throw new Error(t('gallery.notFound'));
    if (entry.paid) throw new Error(t('gallery.paidOnly'));
    const [annotated] = gallery.annotate([entry], [], app.getVersion());
    if (annotated.needsApp) throw new Error(t('gallery.needsApp', { version: entry.minAppVersion }));
    const d = await fetchShard(entry.download.url);
    try {
      if (!gallery.matchesEntry(d.file, entry)) {
        log.warn('gallery-file-changed', { shard: entry.id, host: d.host });
        throw new Error(t('gallery.changed'));
      }
      const r = await prepareInstall(d.file, { origin: { kind: 'gallery', id: entry.id } });
      if (r.ok && (r.review.manifest.id !== entry.id || r.review.manifest.version !== entry.version)) {
        const c = candidates.get(r.review.id);
        candidates.delete(r.review.id);
        c?.cleanup();
        throw new Error(t('gallery.changed'));
      }
      log.info('gallery-install', { shard: entry.id, version: entry.version });
      return r;
    } finally {
      d.cleanup();
    }
  }
  handle('gallery:install', (id) => {
    if (typeof id !== 'string') throw new Error(t('gallery.notFound'));
    return installFromGallery(id);
  });
  // Connectors (0.8.2): listed apart; one installs only if its file is the one the entry pins and
  // it's that connector at that version, then the connector review
  handle('gallery:connectors', async (opts) => {
    const entries = await loadConnectorGallery(opts?.refresh === true);
    push(); // the connector cards show what the fresh list says
    return { ok: true, entries: gallery.annotateConnectors(entries, installedConnectors(), app.getVersion()) };
  });
  async function installConnectorFromGallery(id) {
    const entry = (await loadConnectorGallery()).find((e) => e.id === id);
    if (!entry) throw new Error(t('gallery.connectorNotFound'));
    const [annotated] = gallery.annotateConnectors([entry], [], app.getVersion());
    if (annotated.needsApp) throw new Error(t('gallery.connectorNeedsApp', { version: entry.minAppVersion }));
    const d = await fetchShard(entry.download.url);
    try {
      if (!gallery.matchesEntry(d.file, entry)) {
        log.warn('gallery-file-changed', { connector: entry.id, host: d.host });
        throw new Error(t('gallery.changed'));
      }
      const r = await prepareInstall(d.file, { origin: { kind: 'gallery', id: entry.id, connector: true } });
      if (r.ok && (r.review.kind !== 'connector' || r.review.manifest.id !== entry.id || r.review.manifest.version !== entry.version)) {
        const c = candidates.get(r.review.id);
        candidates.delete(r.review.id);
        c?.cleanup();
        throw new Error(t('gallery.changed'));
      }
      log.info('gallery-install', { connector: entry.id, version: entry.version });
      return r;
    } finally {
      d.cleanup();
    }
  }
  handle('gallery:install-connector', (id) => {
    if (typeof id !== 'string') throw new Error(t('gallery.connectorNotFound'));
    return installConnectorFromGallery(id);
  });
  // An entry's page, shop, code or author, from the index this process read (never an address from
  // the page)
  handle('gallery:open', async (id, what, kind) => {
    const list = kind === 'connector' ? galleryCache?.connectors : galleryCache?.entries;
    const entry = (list || []).find((e) => e.id === id);
    const where = { buy: entry?.buyUrl, source: entry?.source, github: entry?.github ? 'https://github.com/' + entry.github : undefined }[what] ?? entry?.url;
    const url = entry && httpsUrl(where);
    if (!url) throw new Error('No page');
    await shell.openExternal(url);
  });

  // A libreshard:// link from a web page. It only names a file: LibreShard asks before downloading
  // anything, then shows the usual review. While one question is open, other links are ignored, so
  // a page can't stack dialogs.
  let linkOpen = false;
  openLink = async (raw) => {
    const link = links.parseLink(raw);
    if (!link) { log.warn('link-ignored', { link: String(raw).slice(0, 40) }); return; }
    if (linkOpen) { log.warn('link-ignored', { reason: 'busy' }); return; }
    let host = '';
    if (link.url) try { host = new URL(link.url).hostname; } catch { /* download.js says why */ }
    linkOpen = true;
    try {
      showWindow();
      // A gallery link names an entry, a shard's or a connector's: say which one (from the index,
      // not from the link)
      let entry = null;
      if (link.gallery) {
        entry = (await loadGallery()).find((e) => e.id === link.gallery);
        if (!entry) throw new Error(t('gallery.notFound'));
      } else if (link.connector) {
        entry = (await loadConnectorGallery()).find((e) => e.id === link.connector);
        if (!entry) throw new Error(t('gallery.connectorNotFound'));
      }
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: [t('url.download'), t('action.cancel')], defaultId: 0, cancelId: 1, noLink: true,
        message: entry ? t('link.galleryMessage', { name: entry.name, author: entry.author }) : t('link.installMessage', { host: host || '?' }),
        detail: link.connector ? t('link.galleryConnectorDetail') : entry ? t('link.galleryDetail') : t('link.installDetail'),
      });
      log.info('link-opened', { host: host || undefined, gallery: link.gallery, connector: link.connector, accepted: response === 0 });
      if (response !== 0) return;
      const r = link.connector ? await installConnectorFromGallery(entry.id) : entry ? await installFromGallery(entry.id) : await installFromUrl(link.url);
      if (r.ok) win.webContents.send('install:review', r.review);
      else dialog.showErrorBox('LibreShard', r.errors.join('\n'));
    } catch (e) {
      dialog.showErrorBox('LibreShard', e.message);
    } finally {
      linkOpen = false;
    }
  };
  // Windows: the installed app registers the scheme for this user on every start (a moved install
  // keeps working). Linux gets it from the .desktop file of the package, macOS from Info.plist.
  if (process.platform === 'win32' && app.isPackaged && !app.isDefaultProtocolClient('libreshard')) {
    app.setAsDefaultProtocolClient('libreshard');
  }

  handle('install:pick-dev', async () => {
    const r = await dialog.showOpenDialog(win, { title: t('dialog.pickDevFolder'), properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return { ok: true };
    return prepareInstall(r.filePaths[0], { link: true });
  });
  handle('install:confirm', (id) => {
    const c = candidates.get(id);
    if (!c) throw new Error('This install is no longer available; pick the shard again');
    candidates.delete(id);
    if (c.kind === 'connector') {
      try {
        connectorStore.install(c.root, c.manifest, { source: c.origin || undefined });
        log.info('connector-installed', { connector: c.manifest.id, version: c.manifest.version, update: !!c.update });
        connectorHost.restart(c.manifest.id);
      } catch (e) {
        log.error('connector-install-failed', { connector: c.manifest.id, error: e });
        throw e;
      } finally {
        c.cleanup();
      }
      return { ok: true };
    }
    try {
      if (c.link) store.link(c.root, c.manifest); else store.install(c.root, c.manifest, { source: c.origin || undefined });
      // A moved shard installed again (from the notice or not) isn't offered any more
      if (cfg.moved.pending.includes(c.manifest.id)) {
        cfg.moved = { pending: cfg.moved.pending.filter((x) => x !== c.manifest.id) };
        saveConfig(cfg);
      }
      log.info(c.link ? 'shard-linked' : 'shard-installed', { shard: c.manifest.id, version: c.manifest.version, update: !!c.update, backup: c.fromBackup || undefined });
      if (c.after) {
        try { c.after(); } catch (e) { log.warn('backup-shard-state-failed', { shard: c.manifest.id, error: e }); }
      }
    } catch (e) {
      log.error('shard-install-failed', { shard: c.manifest.id, error: e });
      throw e;
    } finally {
      c.cleanup();
      if (c.fromBackup) nextBackupReview();
    }
  });
  handle('install:cancel', (id) => {
    const c = candidates.get(id);
    if (c) { c.cleanup(); candidates.delete(id); }
    if (c?.fromBackup) nextBackupReview();
  });

  /* ---------- Backups ---------- */

  // Export: settings, app rules, each shard's state and the user's installed shards (backup.js).
  // Import: the file is read and checked, the window shows a summary, and only on "Import" are the
  // settings, rules and states applied. Shards not installed here go through the usual install
  // review one after another; their saved state is applied once the user confirms each one.
  const backups = new Map(); // read backups waiting for the user's answer, by a random id
  let restoring = null; // { read, queue } while imported shards wait for their review
  const settingsForBackup = () => Object.fromEntries(Object.keys(SETTINGS).filter((k) => !SETTINGS[k].internal && !SETTINGS[k].local).map((k) => [k, cfg[k]]));

  // opts.sounds: whether the library's sounds go in (the window asks, ticked by default)
  handle('backup:export', async (opts) => {
    const withSounds = opts?.sounds === true;
    const day = new Date().toISOString().slice(0, 10);
    const r = await dialog.showSaveDialog(win, {
      title: t('backup.exportTitle'),
      defaultPath: path.join(app.getPath('documents'), `libreshard-backup-${day}.zip`),
      filters: [{ name: t('backup.filter'), extensions: ['zip'] }],
    });
    if (r.canceled || !r.filePath) return { ok: true, saved: false };
    let rules = {};
    try { rules = JSON.parse(fs.readFileSync(rulesFile, 'utf8')) || {}; } catch { /* no valid rules: none saved */ }
    const zip = backup.createBackup({ appVersion: app.getVersion(), config: settingsForBackup(), rules, bindings: store.allBindings(), state: store.state, shards: store.all(), originalFile: (id) => store.originalFile(id), sounds: withSounds ? sounds.list().map((e) => ({ ...e, file: sounds.file(e) })) : [] });
    fs.writeFileSync(r.filePath, zip);
    log.info('backup-exported', { shards: store.all().filter((e) => !e.bundled && !e.linked).length, sounds: withSounds ? sounds.list().length : 0, bytes: zip.length });
    return { ok: true, saved: true };
  });

  handle('backup:pick', async () => {
    if (restoring) throw new Error(t('backup.busy'));
    const r = await dialog.showOpenDialog(win, { title: t('backup.importTitle'), properties: ['openFile'], filters: [{ name: t('backup.filter'), extensions: ['zip'] }] });
    if (r.canceled || !r.filePaths[0]) return { ok: true, summary: null };
    const read = await backup.readBackup(r.filePaths[0], { settings: SETTINGS });
    if (!read.ok) return { ok: false, errors: read.errors };
    const id = crypto.randomUUID();
    backups.set(id, read);
    const d = read.data;
    const here = (sid) => store.all().find((e) => e.id === sid);
    return {
      ok: true,
      summary: {
        id, appVersion: d.appVersion, createdAt: d.createdAt,
        settings: Object.entries(d.config).filter(([k, v]) => cfg[k] !== v).map(([key, to]) => ({ key, from: cfg[key], to })),
        rules: Object.keys(d.appRules).length,
        install: d.installed.filter((sid) => !here(sid)),
        kept: d.installed.filter((sid) => here(sid)),
        states: Object.keys(d.shards).length,
        // Every key or macro picked for an action, listed before import: once applied they need no
        // approval. What actions open comes from another PC's folders, and web requests reach out to
        // servers: listed apart, and only restored if the user ticks it (backup:apply { opens })
        actionKeys: actionEntries(d, here).filter((a) => !a.open && !a.http),
        actionOpens: actionEntries(d, here).filter((a) => a.open || a.http),
        riskyActionKeys: classifyKeys(Object.values(d.actionBindings).flatMap((map) => Object.values(map).flatMap(bindingKeys))).dangerous,
        // Sounds this PC doesn't have yet
        sounds: d.sounds.filter((x) => !sounds.has(x.id)).map(({ id, name, bytes }) => ({ id, name, bytes })),
      },
    };
  });

  handle('backup:cancel', (id) => {
    const read = backups.get(id);
    if (read) { read.cleanup(); backups.delete(id); }
  });

  // Each action binding in a backup, named for the summary
  function actionEntries(d, here) {
    return Object.entries(d.actionBindings).flatMap(([sid, map]) => Object.entries(map).map(([action, b]) => {
      const label = here(sid)?.actionMap.get(action)?.label;
      return {
        shard: here(sid)?.manifest.name || sid, action: label ? labelFor(label, locale) : action,
        keys: b.keys || null, macro: b.macro || null, open: b.open || null, sound: b.sound || null, builtin: b.builtin || null,
        // A program's or an output's name, for the PC's own targets that name one
        builtinName: (b.app || b.device) ? (b.app || b.device).name : null,
        // A web request by its name, method and address; secret headers are never in a backup
        http: b.http ? { name: b.http.name, method: b.http.method, url: b.http.url, secrets: b.http.headers.filter((h) => h.secret).length } : null,
        connector: b.connector ? connectorLabel(b) : null,
        midi: b.midi || null,
        soundName: b.sound ? (d.sounds.find((x) => x.id === b.sound) || sounds.get(b.sound))?.name || null : null,
      };
    }));
  }
  // A backup's bindings for one shard, without what they open or send unless the user asked for it
  const bindingsToRestore = (map, opens) => Object.fromEntries(Object.entries(map).filter(([, b]) => opens || (!b.open && !b.http)));

  handle('backup:apply', async (id, opts) => {
    const opens = opts?.opens === true;
    const read = backups.get(id);
    if (!read) throw new Error(t('backup.gone'));
    backups.delete(id);
    const d = read.data;
    for (const [key, value] of Object.entries(d.config)) if (cfg[key] !== value) applySetting(key, value);
    if (Object.keys(d.appRules).length) store.writeRules((raw) => { Object.assign(raw, d.appRules); });
    // Shards already here (bundled, or installed before) get their saved state now
    for (const [sid, st] of Object.entries(d.shards)) {
      if (store.all().some((e) => e.id === sid)) store.restoreState(sid, st);
    }
    // Sounds first, so the bindings that play them find them; each is decoded again before it joins
    let soundsAdded = 0;
    for (const e of d.sounds) {
      if (sounds.has(e.id)) continue;
      const buf = read.soundOf(e.id);
      const res = buf ? await addSound(buf, e.name) : { ok: false, reason: 'format' };
      if (res.ok) { sounds.setVolume(e.id, e.volume); soundsAdded++; } else log.warn('backup-sound-refused', { reason: res.reason });
    }
    for (const [sid, map] of Object.entries(d.actionBindings)) {
      if (store.all().some((e) => e.id === sid)) store.restoreBindings(sid, bindingsToRestore(map, opens));
    }
    const queue = d.installed.filter((sid) => !store.all().some((e) => e.id === sid));
    log.info('backup-imported', { settings: Object.keys(d.config).length, rules: Object.keys(d.appRules).length, toInstall: queue.length, opens, sounds: soundsAdded });
    restoring = { read, queue, opens };
    nextBackupReview();
  });

  // Shows the install review of the next imported shard, or finishes the import
  async function nextBackupReview() {
    if (!restoring) return;
    while (restoring.queue.length) {
      const sid = restoring.queue.shift();
      const saved = restoring.read.data.shards[sid];
      const r = await prepareInstall(restoring.read.shardDir(sid), {
        fromBackup: true,
        after: () => {
          if (saved) store.restoreState(sid, saved);
          if (restoring.read.data.actionBindings[sid]) store.restoreBindings(sid, bindingsToRestore(restoring.read.data.actionBindings[sid], restoring.opens));
          // Its source too, so a panel made on the old PC is still the user's own here
          store.restoreOrigin(sid, restoring.read.data.origins[sid], restoring.read.originalOf(sid));
        },
      }).catch((e) => ({ ok: false, errors: [e.message] }));
      if (r.ok && r.review.manifest.id === sid) {
        win.webContents.send('install:review', r.review);
        return;
      }
      if (r.ok) candidates.get(r.review.id)?.cleanup();
      log.warn('backup-shard-skipped', { shard: sid, error: (r.errors || ['the id inside does not match']).join('; ') });
    }
    restoring.read.cleanup();
    restoring = null;
    win.webContents.send('backup:done');
  }

  // Actions: the keys the user picks for a shard's named actions, and the warnings while picking
  // A "Web request" from the Actions window, ready to save: the value of each new secret header
  // goes encrypted to webSecrets and the binding keeps only its reference. A reference given back
  // (a header left as it was) must be one this action's request already has.
  async function saveableHttp(http, current) {
    const clean = cleanHttp(http, { newSecrets: true });
    if (!clean) throw new Error('Invalid web request');
    const known = new Set(((current && current.http && current.http.headers) || []).filter((h) => h.secret).map((h) => h.secret));
    for (const h of clean.headers) {
      if (h.secret === true) {
        h.secret = await webSecrets.put(h.value);
        delete h.value;
      } else if (h.secret !== undefined && !known.has(h.secret)) throw new Error('Type that secret header again');
    }
    return clean;
  }
  // Not while action-bindings.json can't be read: what it names is unknown, and fixing it by hand must
  // find its secrets still there
  const pruneWebSecrets = () => {
    if (store.bindingsUnread) return;
    try { webSecrets.prune(secretRefs(store.bindings)); } catch (e) { log.warn('web-secrets-prune-failed', { error: e }); }
  };
  pruneWebSecrets();

  handle('shard:set-action', async (id, actionId, binding) => {
    const e = entry(id);
    if (typeof actionId !== 'string' || !e.actionMap.has(actionId)) throw new Error('Unknown action');
    if (binding !== null && (!binding || typeof binding !== 'object' || Array.isArray(binding))) throw new Error('Invalid key');
    if (binding && binding.http !== undefined) {
      if (Object.keys(binding).length !== 1) throw new Error('Invalid web request');
      binding = { http: await saveableHttp(binding.http, store.bindingsOf(e.id)[actionId]) };
    }
    // An app, file or folder only if the user picked it in this window (the list or a dialog), so
    // nothing but the user's own choice can become something to open. A web address is typed there.
    const open = binding && binding.open;
    if (open && open.kind !== 'url' && !pickedTargets.has(pickKey(open))) throw new Error('Pick it again');
    // A connector's action: one of an installed connector, taking what this action gives it
    if (binding && binding.connector !== undefined) {
      const c = connectorStore.get(binding.connector);
      const ca = c && c.manifest.actions.find((a) => a.id === binding.action);
      if (!connectorFits(e.actionMap.get(actionId), cleanBinding(binding), ca)) throw new Error('This action can\'t do that');
    }
    store.setBinding(e.id, actionId, binding);
    log.info('action-key', {
      shard: e.id, custom: binding !== null,
      kind: !binding ? null : binding.macro ? 'macro' : open ? 'open-' + open.kind : binding.http ? 'http' : binding.none ? 'none' : binding.sound ? 'sound'
        : binding.builtin ? 'builtin-' + binding.builtin : binding.connector ? 'connector' : binding.midi ? 'midi' : 'keys',
    });
    pruneWebSecrets();
  });

  // "Try" in the web request picker: sends what's typed, saved or not, and says what came back. A
  // secret header is either typed now or the one this action's request already keeps.
  handle('http:try', async (id, actionId, http) => {
    const e = entry(id);
    const current = typeof actionId === 'string' ? store.bindingsOf(e.id)[actionId] : null;
    const clean = cleanHttp(http, { newSecrets: true });
    if (!clean) throw new Error('Invalid web request');
    const known = new Set(((current && current.http && current.http.headers) || []).filter((h) => h.secret).map((h) => h.secret));
    const typed = new Map();
    clean.headers = clean.headers.map((h) => {
      if (h.secret !== true) return h;
      const ref = crypto.randomBytes(8).toString('hex');
      typed.set(ref, h.value);
      return { name: h.name, secret: ref };
    });
    const r = await sendWebRequest(clean, {
      secret: async (ref) => (typed.has(ref) ? typed.get(ref) : known.has(ref) ? webSecrets.get(ref) : null),
      deny: isLibreShard,
    });
    log.info('web-request-try', { shard: e.id, host: new URL(clean.url).host, ok: r.ok, status: r.status, reason: r.ok ? undefined : r.reason });
    return { ok: true, result: r };
  });

  // "Open": the installed apps, and a file, folder or program from a dialog. What's returned here
  // is what shard:set-action (and the editor's save) accepts afterwards. The editor window asks
  // through its own channels, with its window as the dialogs' parent.
  const pickedTargets = new Set();
  const pickKey = (o) => o.kind + '\n' + o.target;
  const openApps = async () => {
    const apps = listApps({ readShortcutLink: (f) => shell.readShortcutLink(f), lang: locale, desktop: currentSystem().desktop });
    for (const a of apps) pickedTargets.add(pickKey({ kind: 'app', target: a.target }));
    const icon = (a) => (process.platform === 'win32'
      ? app.getFileIcon(a.icon || a.target, { size: 'normal' }).then((i) => (i.isEmpty() ? null : i.toDataURL())).catch(() => null)
      : Promise.resolve(null));
    return { ok: true, apps: await Promise.all(apps.map(async (a) => ({ name: a.name, target: a.target, icon: await icon(a) }))) };
  };
  const openPick = async (parent, kind) => {
    if (!['file', 'folder', 'app'].includes(kind) || (kind === 'app' && process.platform !== 'win32')) throw new Error('Invalid kind');
    const r = await dialog.showOpenDialog(parent, kind === 'folder'
      ? { title: t('open.pickFolder'), properties: ['openDirectory'] }
      : kind === 'app'
        ? { title: t('open.pickApp'), properties: ['openFile'], filters: [{ name: t('open.programs'), extensions: ['exe', 'lnk', 'url'] }] }
        : { title: t('open.pickFile'), properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return { ok: true };
    const target = r.filePaths[0];
    pickedTargets.add(pickKey({ kind, target }));
    // A program is named without its extension; a file keeps it
    const base = path.basename(target);
    return { ok: true, open: { kind, target, name: kind === 'app' ? base.replace(/\.(exe|lnk|url)$/i, '') : base } };
  };
  handle('open:apps', openApps);
  // The PC's audio, for its own targets in the Actions window: programs with sound now, and outputs
  // MIDI: the ports to pick from (Windows); on Linux, LibreShard's own port is made ready
  const midiPorts = async () => {
    if (!midi.choosesPort) { const r = await midi.prepare(); return { choosesPort: false, ok: !!r.ok, ports: [], port: '' }; }
    return { choosesPort: true, ok: true, ports: await midi.ports(), port: cfg.midiPort };
  };
  handle('midi:ports', midiPorts);
  // Settings → Discord: the application's id and secret, authorizing it, forgetting it
  handle('discord:set-app', (clientId, secret) => discord.setApp(clientId, secret));
  handle('discord:authorize', () => discord.authorize());
  handle('discord:forget', () => { discord.forget(); return { ok: true }; });
  handle('audio:apps', async () => (audio ? audio.apps() : []));
  handle('audio:outputs', async () => (audio ? audio.outputs() : []));
  handle('open:pick', (kind) => openPick(win, kind));
  /* ---------- Sounds ---------- */

  // A file the user picked, or one from a backup: checked, decoded in the sound window (which gives
  // its length) and copied into the library. { ok, sound, existed } or { ok: false, reason }.
  async function addSound(buf, name) {
    const c = checkSoundFile(buf);
    if (!c.ok) return c;
    const d = await soundHost.decode(buf);
    if (!d.ok) return { ok: false, reason: 'format' };
    return sounds.add(buf, { name, duration: d.duration });
  }
  const addSoundsFromDialog = async (parent) => {
    const r = await dialog.showOpenDialog(parent, {
      title: t('sound.pickTitle'), properties: ['openFile', 'multiSelections'],
      filters: [{ name: t('sound.filter'), extensions: ['mp3', 'wav', 'ogg', 'oga'] }],
    });
    if (r.canceled || !r.filePaths.length) return { ok: true, added: [], refused: [] };
    const added = [];
    const refused = [];
    for (const file of r.filePaths.slice(0, 50)) {
      const name = cleanSoundName(path.basename(file).replace(/\.[^.]+$/, ''));
      let res;
      try {
        const st = fs.statSync(file);
        res = st.size > SOUND_LIMITS.fileBytes ? { ok: false, reason: 'too-big' } : await addSound(fs.readFileSync(file), name);
      } catch { res = { ok: false, reason: 'format' }; }
      if (res.ok) added.push(res.sound.id);
      else refused.push({ name, reason: res.reason });
      log.info('sound-added', { ok: res.ok, reason: res.reason, existed: res.existed });
    }
    return { ok: true, added, refused };
  };
  handle('sounds:add', () => addSoundsFromDialog(win));
  handle('sounds:remove', (id) => {
    if (typeof id !== 'string' || !sounds.has(id)) throw new Error('Unknown sound');
    soundHost.forget(id);
    sounds.remove(id);
    log.info('sound-removed', {});
  });
  handle('sounds:volume', (id, volume) => {
    if (typeof id !== 'string' || !sounds.setVolume(id, volume)) throw new Error('Unknown sound');
  });
  // Try it from the PC window: the same window and output the tablets use
  handle('sounds:play', (id) => (typeof id === 'string' ? soundHost.play(id) : { ok: false }));
  // Trying a sound on tap in Ajustes: on the PC, whatever "where" says
  handle('sounds:tap', (sound, volume) => (typeof sound === 'string' && typeof volume === 'number' && volume >= 0 && volume <= 1
    ? soundHost.tap(sound, { volume }) : { ok: false }));
  handle('sounds:stop', () => { soundHost.stopAll(); });
  handle('sounds:outputs', () => soundHost.outputs());

  // The hidden window that plays sounds: no Node, a preload that only passes messages, its own
  // session (which may list audio outputs and nothing else), and no navigation.
  function openSoundWindow({ onMessage, onGone }) {
    const w = new BrowserWindow({
      show: false, skipTaskbar: true, focusable: false, width: 200, height: 100,
      webPreferences: {
        preload: path.join(__dirname, 'desktop', 'sound-preload.js'),
        partition: 'persist:sounds',
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        autoplayPolicy: 'no-user-gesture-required',
        backgroundThrottling: false,
      },
    });
    const wc = w.webContents;
    const ses = wc.session;
    // Listing outputs with their names needs "media"; choosing one, "speaker-selection"
    ses.setPermissionCheckHandler((_wc, permission) => ['media', 'speaker-selection'].includes(permission));
    ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'speaker-selection'));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    const reply = (e, msg) => { if (e.sender === wc) onMessage(msg); };
    ipcMain.on('sound:reply', reply);
    let ended = false;
    const end = (reason) => {
      if (ended) return;
      ended = true;
      ipcMain.removeListener('sound:reply', reply);
      if (reason) log.warn('sound-window-gone', { reason });
      onGone();
    };
    wc.on('render-process-gone', (_e, d) => { end(d.reason); if (!w.isDestroyed()) w.destroy(); });
    w.on('closed', () => end(null));
    const loaded = new Promise((resolve) => wc.once('did-finish-load', resolve));
    w.loadFile(path.join(__dirname, 'desktop', 'sound.html'));
    return {
      send: (msg) => loaded.then(() => { if (!w.isDestroyed()) wc.send('sound', msg); }),
      close: () => { if (!w.isDestroyed()) w.destroy(); },
    };
  }

  /* ---------- Connectors ---------- */

  const connectorEntry = (id) => {
    const e = typeof id === 'string' && connectorStore.get(id);
    if (!e) throw new Error('Unknown connector');
    return e;
  };
  handle('connector:enable', (id, on) => {
    connectorStore.setEnabled(connectorEntry(id).id, on === true);
    log.info(on === true ? 'connector-enabled' : 'connector-disabled', { connector: id });
  });
  handle('connector:settings', async (id, values) => { await connectorStore.setSettings(connectorEntry(id).id, values); });
  handle('connector:reset', (id) => { connectorStore.resetSettings(connectorEntry(id).id); });
  // A file or folder a connector may read (its manifest's "files"): only ever picked here, in a
  // dialog, by the user. The dialog opens where the manifest suggests, if that exists on this PC.
  handle('connector:pick-file', async (id, entryId) => {
    const e = connectorEntry(id);
    const f = (e.manifest.files || []).find((x) => x.id === entryId);
    if (!f) throw new Error('Unknown file entry');
    const folders = { home: app.getPath('home'), documents: app.getPath('documents'), appData: app.getPath('appData'), localAppData: process.env.LOCALAPPDATA || app.getPath('appData') };
    const current = connectorStore.fileOf(e.id, f.id);
    const suggested = expandSuggest(f.suggest, folders);
    const start = [current, suggested].find((p) => p && fs.existsSync(f.type === 'file' ? path.dirname(p) : p));
    const r = await dialog.showOpenDialog(win, {
      title: labelFor(f.label, locale),
      ...(start ? { defaultPath: start } : {}),
      properties: [f.type === 'folder' ? 'openDirectory' : 'openFile'],
      ...(f.extensions ? { filters: [{ name: labelFor(f.label, locale), extensions: f.extensions }] } : {}),
    });
    if (r.canceled || !r.filePaths[0]) return { ok: true, picked: false };
    connectorStore.setFile(e.id, f.id, r.filePaths[0]);
    log.info('connector-file-picked', { connector: e.id, entry: f.id, type: f.type });
    return { ok: true, picked: true };
  });
  handle('connector:clear-file', (id, entryId) => {
    const e = connectorEntry(id);
    connectorStore.setFile(e.id, entryId, null);
    log.info('connector-file-forgotten', { connector: e.id, entry: entryId });
  });
  handle('connector:restart', (id) => { connectorHost.restart(connectorEntry(id).id); });
  handle('connector:uninstall', async (id) => {
    const e = connectorEntry(id);
    if (!(await confirmBox(t('connectors.uninstallConfirm', { name: e.manifest.name || e.id }), t('connectors.uninstallDetail'), t('dialog.uninstallButton')))) return { ok: false, cancelled: true };
    connectorStore.uninstall(e.id);
    log.info('connector-uninstalled', { connector: e.id });
    return { ok: true };
  });
  // What the details show while open: status, the published state and the connector's log
  handle('connector:details', (id) => {
    const e = connectorEntry(id);
    return { ok: true, run: connectorHost.status(e.id), state: connectorHost.state(e.id), logs: connectorHost.logs(e.id) };
  });
  // "Try" in the details: runs one of the connector's actions from the PC, as a shard would
  handle('connector:try', async (id, action, opts) => {
    const e = connectorEntry(id);
    if (typeof action !== 'string') throw new Error('Unknown action');
    const value = opts && (typeof opts.value === 'number' || typeof opts.value === 'string') ? opts.value : undefined;
    const params = opts && opts.params && typeof opts.params === 'object' && !Array.isArray(opts.params) ? opts.params : undefined;
    const r = await connectorHost.invoke(e.id, action, { value, params });
    log.info('connector-try', { connector: e.id, action, ok: r.ok, reason: r.reason });
    return r;
  });

  // A connector's hidden page. Every layer is needed (docs/plans, spike of 2026-12-21: each alone
  // left a way out): sandboxed and without Node; its own in-memory session; its files only through
  // connector://<id>/ in that session, under a CSP that allows nothing but its own scripts; every
  // other request cancelled; a dead proxy, with WebRTC limited to it; permissions, navigation,
  // redirects and new windows refused. Plus the app-wide resolver rule (top of this file).
  const CONNECTOR_CSP = "default-src 'none'; script-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";
  const CONNECTOR_PROXY = { proxyRules: 'http=127.0.0.1:9;https=127.0.0.1:9;socks=127.0.0.1:9', proxyBypassRules: '<-loopback>' };
  const connectorSessions = new Map(); // id → { ses, ready } (a session can't be destroyed: one per id)
  const connectorFiles = new Map(); // id → { root, main } of the version running now
  const connectorPages = new Map(); // webContents → onMessage

  ipcMain.on('connector:msg', (e, msg) => {
    const onMessage = connectorPages.get(e.sender);
    if (onMessage && e.senderFrame && e.senderFrame === e.sender.mainFrame) onMessage(msg);
  });

  function connectorResponse(id, req) {
    const notFound = () => new Response('', { status: 404 });
    const files = connectorFiles.get(id);
    let u;
    try { u = new URL(req.url); } catch { return notFound(); }
    if (!files || u.hostname !== id || req.method !== 'GET') return notFound();
    const headers = { 'content-security-policy': CONNECTOR_CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' };
    if (u.pathname === '/') {
      const type = /\.mjs$/i.test(files.main) ? ' type="module"' : '';
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${id}</title><script${type} src="/${files.main}"></script></head><body></body></html>`;
      return new Response(html, { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
    }
    // Only its JavaScript files, inside its folder, never through a link
    let rel;
    try { rel = decodeURIComponent(u.pathname).replace(/^\/+/, ''); } catch { return notFound(); }
    if (!/\.m?js$/i.test(rel)) return notFound();
    const root = path.resolve(files.root);
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep)) return notFound();
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile()) return notFound();
      return new Response(fs.readFileSync(file), { headers: { ...headers, 'content-type': 'text/javascript; charset=utf-8' } });
    } catch {
      return notFound();
    }
  }

  function connectorSession(id) {
    let s = connectorSessions.get(id);
    if (s) return s;
    const ses = session.fromPartition(`connector-${id}`, { cache: false });
    ses.protocol.handle('connector', (req) => connectorResponse(id, req));
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>', 'ws://*/*', 'wss://*/*'] }, (d, cb) => cb({ cancel: !d.url.startsWith(`connector://${id}/`) }));
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    s = { ses, ready: ses.setProxy(CONNECTOR_PROXY) };
    connectorSessions.set(id, s);
    return s;
  }

  function openConnectorWindow({ id, root, main, onMessage, onGone }) {
    connectorFiles.set(id, { root, main });
    const { ses, ready } = connectorSession(id);
    const w = new BrowserWindow({
      show: false, skipTaskbar: true, focusable: false, width: 200, height: 100,
      webPreferences: {
        preload: path.join(__dirname, 'desktop', 'connector-preload.js'),
        session: ses,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false,
        navigateOnDragDrop: false,
      },
    });
    const wc = w.webContents;
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('will-frame-navigate', (e) => { if (!e.url.startsWith(`connector://${id}/`)) e.preventDefault(); });
    wc.on('will-redirect', (e) => e.preventDefault());
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    // Uncaught errors go to the connector's log, where its author looks
    wc.on('console-message', (e) => {
      if (e.level === 'error') onMessage({ type: 'log', level: 'error', text: `${e.message} (${path.basename(String(e.sourceId || ''))}:${e.lineNumber})` });
    });
    connectorPages.set(wc, onMessage);
    let ended = false;
    const end = (reason) => {
      if (ended) return;
      ended = true;
      connectorPages.delete(wc);
      onGone(reason);
    };
    wc.on('render-process-gone', (_e, d) => { end(d.reason); if (!w.isDestroyed()) w.destroy(); });
    w.on('closed', () => end('closed'));
    ready.then(() => { if (!w.isDestroyed()) return w.loadURL(`connector://${id}/`); })
      .catch((e) => { log.warn('connector-load-failed', { connector: id, error: e }); end('load'); if (!w.isDestroyed()) w.destroy(); });
    return {
      send: (msg) => { if (!w.isDestroyed()) wc.send('connector', msg); },
      close: () => { if (!w.isDestroyed()) w.destroy(); },
    };
  }
  // Everything above is ready: the enabled connectors start
  connectorHost.sync();

  handle('shard:reset-actions', (id) => { store.resetBindings(entry(id).id); log.info('action-keys-reset', { shard: entry(id).id }); pruneWebSecrets(); });
  // Which of these combos another program took (Windows): { combo: true | false | null }
  handle('actions:taken', (combos) => {
    if (!Array.isArray(combos) || combos.length > 300 || combos.some((c) => typeof c !== 'string' || c.length > 64)) throw new Error('Invalid keys');
    return { ok: true, taken: hotkeys.check([...new Set(combos)]) };
  });

  handle('shard:approve', (id) => { store.approve(entry(id).id); log.info('shard-approved', { shard: entry(id).id }); });
  handle('shard:enable', (id, on) => { store.setEnabled(entry(id).id, on === true); log.info('shard-enabled', { shard: entry(id).id, on: on === true }); });
  handle('shard:open', (id) => { shell.openPath(entry(id).root); });

  // Apps editor. LibreShard itself is never offered: the user is looking at it while choosing.
  handle('apps:open', async () => {
    const list = await focus.openApps();
    if (!list) return { ok: true, apps: null };
    return { ok: true, apps: await withIcons(list.filter((a) => !isSelfApp(a))) };
  });
  handle('apps:detect', async () => {
    const a = await focus.active();
    if (!a) throw new Error(t('apps.detectFailed'));
    if (isSelfApp(a)) throw new Error(t('apps.detectSelf'));
    const found = a.exe ? { exe: a.exe, name: a.name || a.exe, path: a.path } : { match: a.title.slice(0, 100) };
    return { ok: true, app: (await withIcons([found]))[0] };
  });
  handle('shard:set-apps', (id, rule) => { store.setRule(entry(id).id, rule); });
  handle('shard:reset-apps', (id) => { store.resetRule(entry(id).id); });
  handle('shard:settings', (id, values) => { store.setSettings(entry(id).id, values); });
  handle('shard:favorite', (id, on) => { store.setFavorite(entry(id).id, on === true); });
  // The shard's own sound on tap: null (the general one), 'none', a built-in sound or a library sound
  handle('shard:tap-sound', (id, value) => {
    if (value !== null && value !== 'none' && !TAP_SOUNDS.includes(value) && !sounds.has(value)) throw new Error('Unknown sound');
    store.setTapSound(entry(id).id, value);
  });
  handle('shard:move', (id, direction) => { store.move(entry(id).id, direction); });
  handle('shard:reset-settings', (id) => { store.resetSettings(entry(id).id); });
  // Any shard the user installed (not bundled, not a development link) as a .libreshard to share:
  // its files at the root of the zip, without hidden files or links. A panel with images taken
  // from a Stream Deck profile asks first: those images may not be the user's to share.
  handle('shard:export', async (id) => {
    const e = entry(id);
    if (e.bundled || e.linked) throw new Error('Only installed shards can be exported');
    const files = zip.filesUnder(e.root, { hidden: false });
    const bytes = files.reduce((n, f) => n + fs.statSync(path.join(e.root, f)).size, 0);
    if (files.length > installer.LIMITS.maxFiles || bytes > installer.LIMITS.maxBytes) {
      throw new Error(t('export.tooBig', { files: installer.LIMITS.maxFiles, size: Math.round(installer.LIMITS.maxBytes / 1024 / 1024) }));
    }
    if (e.panel) {
      let imported = [];
      try { imported = importedImages(validatePanel(JSON.parse(fs.readFileSync(path.join(e.root, 'panel.json'), 'utf8'))).panel || { pages: [] }); } catch { /* unreadable: nothing to warn about */ }
      if (imported.length && !(await confirmBox(t('export.importedMessage'), t('export.importedDetail'), t('export.continue')))) return { ok: true, saved: false };
    }
    const r = await dialog.showSaveDialog(win, {
      title: t('export.title'),
      defaultPath: path.join(app.getPath('documents'), `${e.id}-${e.manifest.version || '1.0.0'}.libreshard`),
      filters: [{ name: t('export.filter'), extensions: ['libreshard'] }],
    });
    if (r.canceled || !r.filePath) return { ok: true, saved: false };
    fs.writeFileSync(r.filePath, zip.shardZip(e.root));
    log.info('shard-exported', { shard: e.id, version: e.manifest.version, files: files.length, bytes });
    return { ok: true, saved: true };
  });
  // A shard's page (manifest "url"), for an installed shard or one waiting in the install review.
  // The address comes from the validated manifest here, never from the page, and is checked again.
  handle('shard:open-page', async (ref) => {
    const m = ref?.candidate ? candidates.get(ref.candidate)?.manifest : ref?.shard ? entry(ref.shard).manifest : null;
    const url = httpsUrl(m?.url);
    if (!url) throw new Error('This shard has no page');
    await shell.openExternal(url);
  });
  handle('shard:uninstall', async (id) => {
    const e = entry(id);
    if (e.bundled) throw new Error('Bundled shards can be disabled, not uninstalled');
    const detail = e.linked ? t('dialog.uninstall.detailLinked') : t('dialog.uninstall.detail');
    if (await confirmBox(t('dialog.uninstall.message', { name: e.manifest.name || e.id }), detail, t('dialog.uninstallButton'))) {
      store.uninstall(e.id);
      log.info('shard-uninstalled', { shard: e.id, linked: e.linked });
    }
  });

  /* ---------- Panel editor ---------- */

  // Panels without code, in a window of their own (one at a time). The editor works on its own state;
  // only "Save" writes a shard: validated here (validatePanel), built from desktop/panel-template/ and
  // installed with store.install(), which approves its keys, since the user chose them on this PC.
  // A panel made on another PC is edited from its panel.json alone; the rest is generated again.
  // Images live in a draft folder per editor session (libreshard-draft-*, removed on close and, if
  // left behind by a crash, on the next start); saving copies only the ones still in use.
  let editor = null;
  // While the editor is open: { id, meta, panel, images, warnings, imported, copy, draft, dirty }.
  // `copy`: someone else's panel (from the gallery, a web address or a file) is never changed in
  // place. Opening one sets `copy` ({ from: { id, version }, kind, name, original: its panel.json })
  // and leaves `id` null with the name "<name> (copy)", so the first save builds a new shard of the
  // user's own and the original keeps its files, version, source, settings and updates.
  let editing = null;
  const DRAFT_PREFIX = 'libreshard-draft-';
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!name.startsWith(DRAFT_PREFIX)) continue;
    try { fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true }); log.info('draft-removed', { folder: name }); } catch { /* in use or gone */ }
  }
  const editorHandle = (channel, fn) => handleFor(() => editor, EDITOR_URL, channel, fn);
  const iconBodies = require('./shard-base/icons.js');

  const panelImages = (root) => {
    try { return fs.readdirSync(path.join(root, 'images')).map((n) => 'images/' + n); } catch { return []; }
  };
  // An installed panel as the editor needs it, with its images as data: URLs for the preview, and
  // its panel.json exactly as it is on disk (`file`, kept when the panel is copied)
  function readPanel(e) {
    let raw, file;
    try {
      file = fs.readFileSync(path.join(e.root, 'panel.json'));
      raw = JSON.parse(file.toString('utf8'));
    } catch (err) {
      throw new Error(t('editor.unreadable', { error: err.message }));
    }
    const r = validatePanel(raw, { files: new Set(panelImages(e.root)) });
    if (!r.ok) throw new Error(t('editor.unreadable', { error: r.errors.join('; ') }));
    const images = {};
    for (const f of imagesOf(r.panel)) images[f] = 'data:image/png;base64,' + fs.readFileSync(path.join(e.root, f)).toString('base64');
    return { panel: r.panel, warnings: r.warnings, images, file };
  }
  const newPanel = () => ({
    format: 2, grid: { cols: 5, rows: 3 }, actions: [],
    pages: [{ id: 'p1', name: t('editor.pageName', { n: 1 }), layout: 'grid', buttons: [] }],
  });

  // `imported`: a Stream Deck profile read by importStreamDeck(), opened unsaved
  function openEditor(id, imported) {
    if (editor) {
      if (editor.isMinimized()) editor.restore();
      editor.focus();
      return;
    }
    if (imported) {
      editing = { id: null, meta: imported.meta, panel: imported.panel, images: imported.images, warnings: imported.warnings, imported: { report: imported.report, marks: imported.marks, targets: imported.targets || {} } };
    } else if (id) {
      const e = entry(id);
      if (!e.panel) throw new Error('Not a panel');
      const m = e.manifest;
      const meta = { name: m.name, icon: m.icon, description: m.description, author: m.author, apps: m.apps, version: m.version, license: m.license, url: m.url, tags: m.tags };
      const { file, ...read } = readPanel(e);
      const source = store.sourceOf(e.id);
      if (isOwnPanel(source)) {
        editing = { id: e.id, meta, ...read };
      } else {
        const c = copyOfPanel({ id: e.id, meta, format: (name) => t('editor.copyName', { name }) });
        editing = { id: null, meta: c.meta, ...read, copy: { from: c.copiedFrom, kind: source.kind, name: m.name || e.id, original: file } };
      }
    } else {
      editing = { id: null, meta: { name: t('editor.newName'), icon: '' }, panel: newPanel(), images: {}, warnings: [] };
    }
    editing.dirty = false;
    editing.draft = fs.mkdtempSync(path.join(os.tmpdir(), DRAFT_PREFIX));
    fs.mkdirSync(path.join(editing.draft, 'images'));
    if (id) for (const f of panelImages(entry(id).root)) fs.copyFileSync(path.join(entry(id).root, f), path.join(editing.draft, f));
    if (imported) for (const [f, png] of imported.pngs) fs.writeFileSync(path.join(editing.draft, f), png);
    // An imported panel is unsaved from the start: closing asks first
    editing.dirty = !!imported;
    editor = new BrowserWindow({
      width: 1280, height: 840, minWidth: 1000, minHeight: 620, title: t('editor.windowTitle'),
      backgroundColor: '#0d1b2a', icon: path.join(__dirname, 'viewer', 'brand', 'icon-512.png'),
      webPreferences: {
        preload: path.join(__dirname, 'desktop', 'editor-preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    // No menu: Alt has to reach the key capture, and there are no reload shortcuts to lose work with
    editor.setMenu(null);
    editor.webContents.on('will-navigate', (e) => e.preventDefault());
    // The canvas iframe stays on the preview page (a file dropped on it would open that file)
    editor.webContents.on('will-frame-navigate', (e) => { if (!e.isMainFrame && !samePage(e.url, PREVIEW_URL)) e.preventDefault(); });
    editor.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    editor.on('close', async (e) => {
      if (quitting || !editing?.dirty) return;
      e.preventDefault();
      const { response } = await dialog.showMessageBox(editor, {
        type: 'question', buttons: [t('editor.discard'), t('action.cancel')], defaultId: 1, cancelId: 1, noLink: true,
        message: t('editor.unsaved'), detail: t('editor.unsavedDetail'),
      });
      if (response === 0 && editor) { editing.dirty = false; editor.close(); }
    });
    editor.on('closed', () => {
      if (editing?.draft) fs.rmSync(editing.draft, { recursive: true, force: true });
      editor = null;
      editing = null;
    });
    editor.loadFile(EDITOR_PAGE);
    log.info('editor-opened', { shard: editing.id || editing.copy?.from.id || undefined, copy: editing.copy ? true : undefined });
  }
  handle('editor:open', (id) => { openEditor(typeof id === 'string' ? id : null); });

  // A Stream Deck profile as a new panel (streamdeck.js reads it; the profile stays on this PC).
  // Its images are encoded again like the editor's own (at most 288 px, only the pixels) and the
  // panel opens in the editor unsaved, with a summary of what was imported and what wasn't.
  const IMPORT_ERRORS = ['notZip', 'notProfile', 'oldFormat', 'invalid', 'empty'];
  async function importStreamDeck(file) {
    if (editor) { openEditor(); throw new Error(t('import.editorOpen')); }
    let r;
    try {
      r = await streamdeck.readProfile(file, { target: process.platform });
    } catch (e) {
      log.warn('streamdeck-import-failed', { error: e.code || e.message });
      throw new Error(t('import.error.' + (IMPORT_ERRORS.includes(e.code) ? e.code : 'invalid')));
    }
    const pngs = new Map();
    const files = [];
    try {
      for (const src of r.images) {
        let img = nativeImage.createFromPath(src);
        if (img.isEmpty()) { files.push(null); continue; }
        const { width, height } = img.getSize();
        const max = PANEL_LIMITS.image;
        if (width > max || height > max) img = img.resize(width >= height ? { width: max, quality: 'best' } : { height: max, quality: 'best' });
        const png = img.toPNG();
        const f = imageFile(png);
        pngs.set(f, png);
        files.push(f);
      }
    } finally {
      r.cleanup();
    }
    // Pages without a name get "Page n"; folders, the title of the button that opened them
    r.panel.pages.forEach((p, n) => {
      if (!p.name) p.name = p.folder ? p.folderTitle || t('import.folderName') : t('editor.pageName', { n: n + 1 });
      for (const b of p.buttons) {
        const m = r.marks[b.id];
        if (m && m.kind === 'none') b.note = t('import.reason.' + m.reason, { detail: m.detail || '' });
        if (m && m.reason === 'partial') b.note = t('import.reason.partial', { detail: m.detail || '' });
      }
    });
    const v = validatePanel(streamdeck.resolveImages(r.panel, files), { files: new Set(pngs.keys()) });
    if (!v.ok) throw new Error(v.errors.join('\n'));
    // What the profile's Open actions open, where it's on this PC: the editor lists each one for the
    // user to use or leave, and saving accepts it like something picked in a dialog
    for (const p of Object.values(r.targets)) if (p.open && p.open.kind !== 'url') pickedTargets.add(pickKey(p.open));
    const images = {};
    for (const f of imagesOf(v.panel)) images[f] = 'data:image/png;base64,' + pngs.get(f).toString('base64');
    for (const f of [...pngs.keys()]) if (!images[f]) pngs.delete(f);
    log.info('streamdeck-imported', {
      format: r.format, model: String(r.model).slice(0, 40), os: r.source, pages: r.report.pages, buttons: r.report.buttons,
      imported: r.report.imported, images: pngs.size,
    });
    openEditor(null, {
      meta: { name: r.name || t('import.defaultName'), icon: '', apps: r.apps.length ? r.apps : undefined },
      panel: v.panel, images, warnings: v.warnings, pngs, report: r.report, marks: r.marks, targets: r.targets,
    });
    return { ok: true };
  }
  handle('streamdeck:import', async (p) => {
    if (typeof p === 'string') {
      if (!/\.streamdeckprofile$/i.test(p) || !fs.existsSync(p)) throw new Error('File not found');
      return importStreamDeck(p);
    }
    const r = await dialog.showOpenDialog(win, {
      title: t('import.pick'), properties: ['openFile'],
      filters: [{ name: t('import.filter'), extensions: ['streamDeckProfile'] }],
    });
    if (r.canceled || !r.filePaths[0]) return { ok: true };
    return importStreamDeck(r.filePaths[0]);
  });

  editorHandle('editor:init', () => ({
    ok: true, platform: process.platform, locale, strings: i18n.strings(locale), icons: iconBodies, limits: PANEL_LIMITS,
    id: editing.id, meta: { name: editing.meta.name || '', icon: editing.meta.icon || '', tags: editing.meta.tags || [] }, tags: TAGS, maxTags: MAX_TAGS,
    panel: editing.panel, images: editing.images, warnings: editing.warnings, imported: editing.imported || null,
    copyOf: editing.copy ? { name: editing.copy.name, version: editing.copy.from.version, kind: editing.copy.kind } : null,
    custom: customOf(editing.id),
    connectors: editorConnectors(),
  }));
  // The installed connectors, for the editor's "Connector" choices, what buttons follow and the text
  // tokens: their actions and what they publish, in the user's language
  const editorConnectors = () => connectorStore.all().map((e) => ({ id: e.id, name: e.manifest.name || e.id, enabled: e.enabled, manifest: localConnector(e.manifest) }));
  // What a connector publishes now (its scenes, its sources), for picking params and values
  editorHandle('editor:connector-state', (id) => {
    const e = connectorStore.get(id);
    if (!e) throw new Error('Unknown connector');
    return { ok: true, state: connectorHost.state(e.id) };
  });
  // What the user chose on this PC (Actions window) for the actions of the panel being edited, as
  // the tablet would see it (a sound by its id, for its name), plus { none: true } for an action left
  // unassigned: { actionId: value }
  function customOf(id) {
    if (!id || !store.get(id)) return {};
    const out = {};
    for (const [actionId, b] of Object.entries(store.bindingsOf(id))) {
      out[actionId] = b.none ? { none: true } : b.keys !== undefined ? { keys: b.keys } : b.open ? { open: b.open.name } : b.http ? { http: b.http.name } : b.sound ? { sound: b.sound }
        : b.builtin ? { builtin: b.builtin } : b.connector ? { connector: connectorLabel(b) } : b.midi ? { midi: b.midi } : { macro: true };
    }
    return out;
  }
  // The live warnings: the install review's risk classes, and keys this system can't press
  // (`types`: a macro types text, which counts as typing, as in the install review)
  editorHandle('editor:check', (combos, types) => {
    if (!Array.isArray(combos) || combos.length > 1000 || combos.some((c) => typeof c !== 'string')) throw new Error('Invalid keys');
    const valid = combos.filter((c) => { try { keys.parse(c); return true; } catch { return false; } });
    return { ok: true, risk: classifyKeys(valid, { types: types === true }), unavailable: valid.filter((c) => keys.unavailable(c).length) };
  });
  // An image for a button. The editor already decoded the user's file (PNG, JPEG, WebP or GIF) in its
  // sandboxed page and sends a PNG of at most 288 px (640 px for a button background, 1920 px for the
  // panel background); here it's checked, shrunk if needed and encoded
  // again (dropping anything but the pixels), then kept in the draft under its hash.
  editorHandle('editor:add-image', (bytes, use) => {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 16 * 1024 * 1024) throw new Error(t('editor.imageInvalid'));
    // An icon is small; a button's background can cover several cells
    let img = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (img.isEmpty()) throw new Error(t('editor.imageInvalid'));
    const { width, height } = img.getSize();
    const max = { button: PANEL_LIMITS.buttonImage, background: PANEL_LIMITS.background }[use] || PANEL_LIMITS.image;
    if (width > max || height > max) img = img.resize(width >= height ? { width: max, quality: 'best' } : { height: max, quality: 'best' });
    const png = img.toPNG();
    const file = imageFile(png);
    fs.writeFileSync(path.join(editing.draft, file), png);
    return { ok: true, file, url: 'data:image/png;base64,' + png.toString('base64') };
  });
  // What an action opens or plays is picked in the editor as in the Actions window, and saved with
  // the panel (to action-bindings.json, never to panel.json)
  editorHandle('editor:open-apps', openApps);
  editorHandle('editor:midi-ports', midiPorts);
  editorHandle('editor:audio-apps', async () => (audio ? audio.apps() : []));
  editorHandle('editor:audio-outputs', async () => (audio ? audio.outputs() : []));
  editorHandle('editor:open-pick', (kind) => openPick(editor, kind));
  editorHandle('editor:sounds', () => ({ ok: true, list: sounds.list().map((s) => ({ id: s.id, name: s.name, duration: s.duration })) }));
  editorHandle('editor:sound-add', () => addSoundsFromDialog(editor));
  editorHandle('editor:sound-play', (id) => (typeof id === 'string' ? soundHost.play(id) : { ok: false }));
  editorHandle('editor:dirty', (on) => { if (editing) editing.dirty = on === true; });
  editorHandle('editor:close', () => { editor.close(); });
  // What the editor picked for "open" and "sound" actions: { actionId: { open } | { sound } | { none } },
  // only what this session listed, a dialog returned or an imported profile proposed (or a typed web
  // address), and sounds that exist. { none: true } leaves the action unassigned on purpose.
  function cleanTargets(raw) {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length > PANEL_LIMITS.actions) throw new Error('Invalid targets');
    const out = {};
    for (const [actionId, b] of Object.entries(raw)) {
      const clean = cleanBinding(b);
      if (!clean || !(clean.open || clean.sound || clean.none)) throw new Error('Invalid targets');
      if (clean.open && clean.open.kind !== 'url' && !pickedTargets.has(pickKey(clean.open))) throw new Error(t('editor.pickAgain'));
      if (clean.sound && !sounds.has(clean.sound)) throw new Error(t('sound.missing'));
      out[actionId] = clean;
    }
    return out;
  }
  editorHandle('editor:save', (panel, meta, rawTargets) => {
    const targets = cleanTargets(rawTargets);
    const r = validatePanel(panel, { files: new Set(panelImages(editing.draft)) });
    if (!r.ok) throw new Error(r.errors.join('\n'));
    // The editor never produces anything validatePanel would drop: if it did, saving would lose it
    if (r.warnings.length) throw new Error(t('editor.invalid', { details: r.warnings.slice(0, 5).join('\n') }));
    const name = typeof meta?.name === 'string' ? meta.name.trim() : '';
    if (!name) throw new Error(t('editor.nameRequired'));
    const icon = typeof meta?.icon === 'string' ? [...meta.icon.trim()].slice(0, 4).join('') : '';
    const tags = Array.isArray(meta?.tags) ? cleanTags(meta.tags.filter((x) => typeof x === 'string')) : [];
    const template = {};
    for (const f of fs.readdirSync(PANEL_TEMPLATE)) template[f] = fs.readFileSync(path.join(PANEL_TEMPLATE, f), 'utf8');
    const built = buildShard({
      panel: r.panel, meta: { ...editing.meta, id: editing.id || undefined, name, icon, tags }, template,
      names: {
        key: (combo) => Keycodes.label(combo, process.platform), macro: 'Macro', open: t('editor.kind.open'), sound: t('editor.kind.sound'), value: t('editor.type.slider'),
        long: (label) => t('editor.nameLong', { label }), double: (label) => t('editor.nameDouble', { label }),
        connector: (d) => { const l = connectorLabel(d); return `${l.name}: ${l.action}` + (d.value !== undefined ? ' · ' + d.value : ''); },
        builtin: (d) => t('builtin.' + d.builtin, { name: (d.app || d.device || {}).name }),
        midi: (m) => t(m.type === 'note' ? 'midi.chip.note' : m.type === 'program' ? 'midi.chip.program' : m.value === undefined ? 'midi.chip.cc' : 'midi.chip.ccValue',
          { number: m.number, channel: m.channel, value: m.value }),
      },
    });
    const checked = validateManifest(built.manifest, { appVersion: app.getVersion() });
    if (!checked.ok) throw new Error(checked.errors.join('\n'));
    // A connector action with what it needs (params), a program's volume or an output (0.8.2) was
    // picked here, on the PC: it becomes this PC's binding when it's new or changed since the last
    // save, or the action has none (a choice made later in the Actions window stays). The manifest
    // has it without a default.
    const prevDefaults = new Map(((editing.id && editing.panel && editing.panel.actions) || []).map((a) => [a.id, JSON.stringify(a.default ?? null)]));
    const picked = [];
    for (const a of r.panel.actions) {
      if (!pickedHere(a.default)) continue;
      const binding = cleanBinding(a.default);
      const own = checked.manifest.actions.find((x) => x.id === a.id);
      if (!binding || !fitsKind(own.kind, binding, own.options)) throw new Error(t('editor.connectorInvalid', { name: a.label || a.id }));
      const ca = binding.connector && connectorStore.get(binding.connector)?.manifest.actions.find((x) => x.id === binding.action);
      if (ca && !connectorFits(own, binding, ca)) throw new Error(t('editor.connectorInvalid', { name: a.label || a.id }));
      picked.push({ id: a.id, binding, fresh: prevDefaults.get(a.id) !== JSON.stringify(a.default) });
    }
    // Actions whose default changed in the editor: what the user picked for them in the Actions
    // window goes, so the keys just chosen here are the ones that work. So does what was picked for
    // actions the panel no longer has (pruneBindings), whose ids a new action may take.
    const was = (a) => JSON.stringify([a.kind, a.default ?? null]);
    const before = new Map((editing.id && store.get(editing.id) ? store.get(editing.id).manifest.actions : []).map((a) => [a.id, was(a)]));
    const changed = checked.manifest.actions.filter((a) => before.has(a.id) && before.get(a.id) !== was(a)).map((a) => a.id);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-save-'));
    try {
      for (const [f, content] of Object.entries(built.files)) fs.writeFileSync(path.join(dir, f), content);
      const images = imagesOf(r.panel);
      if (images.length) fs.mkdirSync(path.join(dir, 'images'));
      for (const f of images) fs.copyFileSync(path.join(editing.draft, f), path.join(dir, f));
      // Whatever it was before 0.5.1, a panel saved here is now the user's own
      store.install(dir, checked.manifest, { source: { kind: 'editor' } });
      store.pruneBindings(built.manifest.id);
      const own = store.bindingsOf(built.manifest.id);
      for (const actionId of changed) if (own[actionId]) store.setBinding(built.manifest.id, actionId, null);
      for (const x of picked) if (x.fresh || !store.bindingsOf(built.manifest.id)[x.id]) store.setBinding(built.manifest.id, x.id, x.binding);
      // What the editor picked to open or play, for actions of that kind
      for (const a of checked.manifest.actions) {
        const b = targets[a.id];
        if (b && ((a.kind === 'open' && (b.open || b.none)) || (a.kind === 'sound' && (b.sound || b.none)))) store.setBinding(built.manifest.id, a.id, b);
      }
    } catch (e) {
      log.error('panel-save-failed', { shard: built.manifest.id, error: e });
      throw e;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // A copy remembers what it came from, for a future review of what changed in the original. It's
    // already saved: if this fails, the copy stays a plain panel of the user's.
    const copy = editing.copy;
    if (copy) {
      try { store.setCopiedFrom(built.manifest.id, copy.from, copy.original); } catch (e) {
        log.warn('panel-copy-origin-failed', { shard: built.manifest.id, error: e });
      }
    }
    // Tablets showing this panel reload it (like a development shard); new ones see it in the menu
    store.emit('files', built.manifest.id);
    log.info('panel-saved', {
      actions: checked.manifest.actions.length, reset: changed.length || undefined, targets: Object.keys(targets).length || undefined,
      shard: built.manifest.id, version: built.manifest.version, new: !editing.id, copyOf: copy?.from.id,
      pages: r.panel.pages.length, buttons: r.panel.pages.reduce((n, p) => n + p.buttons.length, 0),
    });
    editing.id = built.manifest.id;
    editing.meta = { ...editing.meta, name, icon, tags, version: built.manifest.version };
    editing.panel = r.panel; // what the next save compares its connector picks with
    editing.imported = null;
    editing.copy = null; // from now on the copy is the user's own and saves in place
    editing.dirty = false;
    push(); // the PC window shows the new shard and what it's a copy of
    return { ok: true, id: built.manifest.id, version: built.manifest.version, name: built.manifest.name, copied: !!copy, custom: customOf(built.manifest.id) };
  });

  /* ---------- Local panel ("This PC") ---------- */

  // For a touch screen on this PC: the viewer in its own window that never takes the focus, so the
  // keys still land in the app in front (WS_EX_NOACTIVATE on Windows, a non-activating panel on
  // macOS). It signs in as the single local device, created anew each time the window opens: only
  // token hashes are stored, so an old token can't be handed out again.
  let panel = null;
  let panelToken = null; // given once to the panel's preload, then forgotten
  const panelOrigin = () => `http://localhost:${cfg.port}`;
  const panelSession = session.fromPartition('persist:panel');
  // The viewer may only go full screen (the panel's own window); everything else is refused
  panelSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'));
  panelSession.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');

  const fromPanel = (e) => !!panel && e.sender === panel.webContents && !!e.senderFrame?.url.startsWith(panelOrigin() + '/');
  ipcMain.on('panel:token', (e) => {
    const ok = fromPanel(e);
    e.returnValue = ok ? panelToken : null;
    if (ok) panelToken = null;
  });

  // Linux: the panel has no frame (see openPanel), so the viewer draws a bar that moves, resizes and
  // closes it through these messages. Positions come from the real cursor, never from the page.
  let gesture = null; // { kind, cursor, bounds } while a drag or resize is going on
  ipcMain.on('panel:gesture', (e, kind, phase) => {
    if (!fromPanel(e) || !['move', 'resize'].includes(kind) || !['start', 'update', 'end'].includes(phase)) return;
    if (phase === 'start') {
      gesture = { kind, cursor: screen.getCursorScreenPoint(), bounds: panel.getBounds() };
      return;
    }
    if (!gesture || gesture.kind !== kind) return;
    const p = screen.getCursorScreenPoint();
    const dx = p.x - gesture.cursor.x, dy = p.y - gesture.cursor.y;
    const b = gesture.bounds;
    if (kind === 'move') panel.setPosition(b.x + dx, b.y + dy);
    else panel.setSize(Math.max(PANEL_MIN.width, b.width + dx), Math.max(PANEL_MIN.height, b.height + dy));
    if (phase === 'end') gesture = null;
  });
  ipcMain.on('panel:close', (e) => { if (fromPanel(e)) panel.close(); });

  // Saved bounds, if they still fall on a screen (a monitor may have been unplugged since)
  function savedPanelBounds() {
    const b = cfg.panelBounds;
    if (!b) return null;
    const a = screen.getDisplayMatching(b).workArea;
    return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y ? b : null;
  }

  function openPanel() {
    if (panel) {
      if (panel.isMinimized()) panel.restore();
      panel.showInactive();
      return;
    }
    panelToken = devices.add(t('devices.thisPc'), '127.0.0.1', { local: true }).token;
    // focusable: false keeps the focus on the app in front when the panel is tapped. On Linux, Electron
    // does that with an override-redirect window: the window manager never focuses it (checked on GNOME,
    // where every managed window type took the focus on a click), but it also gets no frame, can't be
    // moved, resized or closed by the desktop and always stays on top. The viewer's own bar replaces
    // the frame there (panel-preload.js and the panel:gesture / panel:close messages).
    panel = new BrowserWindow({
      ...(savedPanelBounds() || { width: 900, height: 640 }),
      minWidth: PANEL_MIN.width, minHeight: PANEL_MIN.height,
      focusable: false,
      ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
      title: t('panel.title'), autoHideMenuBar: true,
      backgroundColor: '#0d1b2a', icon: path.join(__dirname, 'viewer', 'brand', 'icon-512.png'),
      webPreferences: {
        preload: path.join(__dirname, 'desktop', 'panel-preload.js'),
        partition: 'persist:panel',
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    // Set here, not as a window option: the option is ignored on a window that never activates
    const keepOnTop = () => { if (cfg.panelAlwaysOnTop) panel.setAlwaysOnTop(true, PANEL_TOP_LEVEL); };
    keepOnTop();
    const wc = panel.webContents;
    panel.on('page-title-updated', (e) => e.preventDefault()); // keep "LibreShard · This PC"
    wc.on('will-navigate', (e, url) => { if (new URL(url).origin !== panelOrigin()) e.preventDefault(); });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    // Linux: the window manager can't make the frameless panel full screen either, so the panel covers
    // the display here and gets its bounds back when the viewer leaves full screen. By the time the
    // event arrives Electron already reports the display's bounds, so the windowed ones are tracked
    // beforehand. It also believes the window sits at the display's corner while X still has it where
    // it was, so a first nudge makes it really move.
    let windowedBounds = null; // set while the panel covers the display
    let lastWindowed = panel.getBounds();
    if (process.platform === 'linux') {
      const track = () => { if (!windowedBounds && !panel.isFullScreen()) lastWindowed = panel.getBounds(); };
      panel.on('move', track);
      panel.on('resize', track);
      panel.on('enter-html-full-screen', () => {
        windowedBounds = lastWindowed;
        const b = screen.getDisplayMatching(windowedBounds).bounds;
        setTimeout(() => {
          if (!panel || panel.isDestroyed()) return;
          panel.setBounds({ ...b, x: b.x + 1 });
          panel.setBounds(b);
        }, 0);
      });
      panel.on('leave-html-full-screen', () => {
        const b = windowedBounds;
        if (b) setTimeout(() => { if (panel && !panel.isDestroyed()) panel.setBounds(b); windowedBounds = null; }, 0);
      });
    }

    let saveTimer = null;
    const saveBounds = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (!panel || panel.isDestroyed() || windowedBounds || panel.isFullScreen() || panel.isMaximized() || panel.isMinimized()) return;
        cfg.panelBounds = panel.getBounds();
        saveConfig(cfg);
      }, 500);
    };
    panel.on('move', saveBounds);
    panel.on('resize', saveBounds);

    // Windows can't move or resize with the mouse a window that never activates (a finger on the title
    // bar can). While the mouse moves over the frame, the panel may take the focus so it drags like any
    // window. It lets go when the drag or resize ends and when the pointer is back on the shard, and
    // Windows returns the focus to the app that had it.
    let frameTimer = null;
    if (process.platform === 'win32') {
      const inside = (p, r) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
      // setFocusable() drops always-on-top, so it's applied again after each switch
      const letGo = () => { if (panel.isFocusable()) { panel.setFocusable(false); keepOnTop(); } };
      const same = (a, b) => !!a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
      let last = null, lastBounds = null, hovering = 0;
      frameTimer = setInterval(() => {
        if (!panel.isVisible()) return;
        const p = screen.getCursorScreenPoint();
        const b = panel.getBounds();
        const moving = !!last && (p.x !== last.x || p.y !== last.y);
        const still = same(lastBounds, b);
        last = p;
        lastBounds = b;
        if (panel.isFocusable()) {
          if (inside(p, panel.getContentBounds())) letGo();
          return;
        }
        // Only a mouse: it moves over the frame for a while with the window still. A finger jumps there
        // once, then rests or drags the window (which needs no focus), and a touch on the shard doesn't
        // move the pointer at all, so a finger must never make the panel focusable.
        hovering = moving && still && inside(p, b) && !inside(p, panel.getContentBounds()) ? hovering + 1 : 0;
        if (hovering >= 2) {
          hovering = 0;
          panel.setFocusable(true);
          keepOnTop();
          panel.setSkipTaskbar(true); // focusable windows get a taskbar button; the panel never has one
        }
      }, 50);
      wc.on('input-event', (_e, input) => { if (input.type === 'mouseMove') letGo(); });
      panel.on('moved', letGo);
      panel.on('resized', letGo);
    }

    panel.on('closed', () => {
      clearInterval(frameTimer);
      clearTimeout(saveTimer);
      panel = null;
      panelToken = null;
    });
    panel.loadURL(panelOrigin() + '/?embedded=1');
  }

  /* ---------- Tray ---------- */

  // The tray keeps LibreShard (and the server) running with the window closed. Some Linux desktops
  // have no tray; then closing the window quits as before.
  let tray = null;
  function updateTray() {
    if (!tray) return;
    tray.setToolTip(server.isPaused() ? `LibreShard · ${t('status.paused')}` : 'LibreShard');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: t('tray.open'), click: showWindow },
      { label: t('tray.panel'), click: openPanel },
      { label: server.isPaused() ? t('action.resume') : t('action.pause'), click: () => togglePause() },
      { type: 'separator' },
      { label: t('tray.quit'), click: () => app.quit() },
    ]));
  }
  async function togglePause() {
    await server.setPaused(!server.isPaused());
    updateTray();
    push();
  }
  try {
    const icon = nativeImage.createFromPath(path.join(__dirname, 'viewer', 'brand', 'icon-192.png'));
    tray = new Tray(icon.resize({ width: process.platform === 'darwin' ? 18 : 32 }));
    tray.on('click', showWindow); // Windows; on Linux the menu opens instead
    updateTray();
  } catch (e) {
    log.warn('no-tray', { error: e });
    tray = null;
  }

  /* ---------- Window ---------- */

  const startHidden = process.argv.includes('--hidden') && !!tray;
  win = new BrowserWindow({
    show: !startHidden,
    width: 860, height: 780, minWidth: 620, minHeight: 520, autoHideMenuBar: true, title: 'LibreShard',
    backgroundColor: '#0d1b2a', icon: path.join(__dirname, 'viewer', 'brand', 'icon-512.png'),
    webPreferences: {
      preload: path.join(__dirname, 'desktop', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // The page never navigates or opens windows
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('unresponsive', () => log.warn('window-unresponsive'));
  win.on('responsive', () => log.info('window-responsive'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.once('did-finish-load', () => {
    const link = pendingLink || links.linkInArgs(process.argv.slice(1));
    const file = pendingFile || process.argv.slice(1).find((a) => SHARD_FILE.test(a));
    pendingFile = null;
    pendingLink = null;
    if (link) openLink(link);
    else openShardFile(file);
  });
  // With a tray, closing the window only hides it (the tablets keep working); the first time, say so
  let hintShown = false;
  win.on('close', (e) => {
    if (quitting || !tray || !cfg.closeToTray) return;
    e.preventDefault();
    win.hide();
    if (!hintShown && Notification.isSupported()) {
      hintShown = true;
      new Notification({ title: 'LibreShard', body: t('tray.stillRunning') }).show();
    }
  });
  // Closing the window for real (no tray, or quitting) takes the panel with it
  win.on('closed', () => {
    if (panel) panel.destroy();
    if (editor) editor.destroy();
    soundHost.close();
    connectorHost.stopAll();
  });
  win.loadFile(DESKTOP_PAGE);
}

app.on('window-all-closed', () => app.quit());
