const $ = (id) => document.getElementById(id);
const BACK_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';
const FS_ON_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
const ZOOM_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>';
const FS_OFF_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';

let ws, authed = false, shards = [], current = null;
// ?embedded=1: the local panel window inside LibreShard on the PC. Only the interface changes:
// no automatic full screen, no screen wake, no pairing form (the app gives it its token).
const embedded = new URLSearchParams(location.search).has('embedded');
let wasAuthed = false; // after the first sign-in, a reconnection refetches the list (it may have changed meanwhile)

// UI strings come from the PC (i18n/*.json), in the tablet's language unless the PC chose one
let strings = {};
let pageVersion = null; // the app version that served this page (from /api/strings)
let updateShown = false;
let shardQuery = ''; // ?lang=…&os=… for every shard: its language and the PC's system (see shard-api.js)
function t(key, vars = {}) {
  return (strings[key] || key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
const stringsReady = fetch('/api/strings?lang=' + encodeURIComponent(navigator.language || ''))
  .then((r) => r.json())
  .then((r) => {
    strings = r.strings || {};
    document.documentElement.lang = r.locale || 'en';
    shardQuery = new URLSearchParams({ lang: r.shardLang || r.locale || 'en', os: r.platform || '' }).toString();
    pageVersion = r.version || null;
    for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  })
  .catch(() => {});
const held = new Map(); // held keys, actions and mouse buttons: "shardId|k|ctrl", "shardId|a|talk" or "shardId|b|left" → the 'up' that releases it

const label = (s) => String(s.name || s.id);
const send = (obj) => (ws && ws.readyState === 1 ? (ws.send(JSON.stringify(obj)), true) : false);

/* ---------- Connection ---------- */
// Each paired tablet keeps its own device token. The QR brings a one-time pairing token in
// ?pair=…; without it, the user types the 6-digit code shown on the PC.
const TOKEN_KEY = 'device-token';
// The id of the PC this tablet paired with, from ok/paired. Sent with the token, so another
// LibreShard answering at this address says so (4009) instead of making the tablet forget its token
const PC_KEY = 'pc-id';
const OTHER_PC_RETRY_MS = 15000;
let pendingPair = null; // QR token kept in case the saved device token turns out to be revoked
let retryTimer;

// A readable name for the PC's device list, such as "iPad · Safari"
function deviceName() {
  const ua = navigator.userAgent;
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const os = ipad ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : t('viewer.device');
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : t('viewer.browser');
  return os + ' · ' + browser;
}

function showLock(message) {
  if (embedded) {
    // The app signs the panel in by itself: a code typed here can't help, reopening the panel does
    message = t('viewer.panelReopen');
    for (const el of $('pairForm').querySelectorAll('input, button, [data-i18n="viewer.pairPrompt"]')) el.hidden = true;
  }
  $('msg').textContent = message || '';
  $('movedLink').hidden = true;
  $('code').value = '';
  $('lock').classList.add('on');
  $('offline').hidden = true;
}

// mode: { token } for a paired device, { pairToken } from the QR, { code } typed by hand, or
// { moveToken } when the tablet arrives at the fixed address (see moveToFixed)
function connect(mode) {
  clearTimeout(retryTimer);
  let lastError = null;
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onopen = () => {
    if (mode.token) send({ type: 'auth', token: mode.token, pc: localStorage.getItem(PC_KEY) || undefined });
    else if (mode.moveToken) send({ type: 'move', token: mode.moveToken });
    else send({ type: 'pair', token: mode.pairToken, code: mode.code, name: deviceName() });
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'paired') {
      localStorage.setItem(TOKEN_KEY, m.token);
      localStorage.removeItem(MOVED_KEY);
      if (m.carry) applyCarry(m.carry);
    }
    if (m.type === 'ok' || m.type === 'paired') {
      authed = true;
      if (typeof m.pc === 'string' && /^[0-9a-f]{32}$/.test(m.pc)) localStorage.setItem(PC_KEY, m.pc);
      // The shard list and files need this session token; a new one (the PC restarted) reloads the open shard
      // So does a new address for shards (the PC's IP changed)
      const origin = shardOriginFrom(m.shardOrigin);
      const renewed = (session !== null && session !== m.session) || (wasAuthed && origin !== shardOrigin);
      session = m.session;
      shardOrigin = origin;
      if (renewed && current) reloadShard();
      pendingPair = null;
      $('msg').textContent = '';
      $('lock').classList.remove('on');
      $('offline').hidden = true;
      setPaused(m.paused);
      setTapSound(m.tapSound);
      checkVersion(m.version);
      fixedUrl = fixedOrigin(m.fixedUrl);
      updateMove();
      if (current) send({ type: 'open', shard: current });
      if (current && live.watching) send({ type: 'watch', shard: current });
      const listed = wasAuthed ? resync() : stringsReady.then(loadShards).then(firstRoute);
      // Each connection starts with auto-switch off on the PC. It's turned on once the list is
      // here, since the PC may answer at once with a shard to open.
      if (autoSwitchOn()) listed.then(sendAutoSwitch);
      wasAuthed = true;
    }
    if (m.type === 'pending') $('msg').textContent = t('viewer.pending');
    if (m.type === 'paused') setPaused(m.value);
    if (m.type === 'tap-sound') setTapSound(m);
    if (m.type === 'shards-changed') refreshShards();
    if (m.type === 'settings') onSettings(m.shard, m.values);
    if (m.type === 'actions') onActions(m.shard, m.actions);
    if (m.type === 'state') onLiveState(m);
    if (m.type === 'shard-files-changed' && m.shard === current) reloadShard();
    if (m.type === 'focus' && m.shard === current) showFocus(m);
    if (m.type === 'switch' && typeof m.shard === 'string') requestSwitch(m.shard);
    if (m.type === 'error') lastError = m;
    if (m.type === 'denied' && m.pointer) showToast(t('viewer.pointerDenied'));
    else if (m.type === 'denied') console.warn(m.action ? 'Action not approved:' : 'Key not allowed by the shard:', m.action || m.keys);
    if (m.type === 'unbound') showToast(t(m.value ? 'viewer.unboundValue' : 'viewer.unbound'));
    if (m.type === 'blocked' && m.reason === 'self') {
      showToast(t(m.pointer ? 'viewer.blockedSelfPointer' : 'viewer.blockedSelf'));
      if (navigator.vibrate) navigator.vibrate([30, 60, 30]);
    } else if (m.type === 'blocked' && m.reason === 'elevated') {
      showToast(t('viewer.blockedElevated', { app: m.active || '?' }));
      if (navigator.vibrate) navigator.vibrate([30, 60, 30]);
    } else if (m.type === 'blocked') {
      const where = (m.apps || []).join(', ');
      const now = m.active ? t('viewer.activeNow', { app: m.active }) : t('viewer.activeUnknown');
      // The PC offers to add the program it detected; the tablet only says "yes" for this shard
      const action = m.canAllow
        ? { label: t('viewer.allowHere', { app: m.app }), run: () => send({ type: 'allow-app', shard: m.shard }) }
        : null;
      showToast(t('viewer.blocked', { apps: where }) + ' ' + now, action);
      if (navigator.vibrate) navigator.vibrate([30, 60, 30]);
    }
    if (m.type === 'allowed') showToast(t('viewer.allowed', { app: m.app }));
    if (m.type === 'error' && m.code === 'allow-failed') showToast(t('viewer.allowFailed'));
    if (m.type === 'error' && m.code === 'busy') showToast(t('viewer.busy'));
    if (m.type === 'error' && m.code === 'open-failed') showToast(t(m.reason === 'missing' ? 'viewer.openMissing' : 'viewer.openFailed', { name: m.name || '?' }));
    // A web request that failed: by its name and, when the server answered, the status it gave
    if (m.type === 'error' && m.code === 'http-failed') showToast(t(m.status ? 'viewer.httpStatus' : 'viewer.httpFailed', { name: m.name || '?', status: m.status }));
    if (m.type === 'error' && m.code === 'sound-failed') showToast(t(m.reason === 'missing' ? 'viewer.soundMissing' : 'viewer.soundFailed'));
    if (m.type === 'error' && m.code === 'key-unavailable') showToast(t('viewer.keyUnavailable', { keys: m.keys.toUpperCase() }));
    if (m.type === 'error' && m.code === 'text-failed') showToast(t('viewer.textFailed'));
    if (m.type === 'error' && m.code === 'set-failed') showToast(m.reason === 'not-playing' && m.name ? t('viewer.appNotPlaying', { name: m.name }) : t('viewer.setFailed'));
    // One of the PC's own triggers (0.8.2): an output that isn't connected says which
    if (m.type === 'error' && m.code === 'midi-failed') showToast(t(m.reason === 'no-port' ? 'viewer.midiNoPort' : m.reason === 'unavailable' ? 'viewer.midiUnavailable' : 'viewer.midiFailed'));
    if (m.type === 'error' && m.code === 'builtin-failed') {
      // Discord: not set up or authorized on the PC, not running, or it didn't answer
      const discord = /^discord-/.test(m.builtin || '');
      showToast(discord ? t(m.reason === 'not-set-up' || m.reason === 'unauthorized' ? 'viewer.discordSetUp' : m.reason === 'not-running' ? 'viewer.discordClosed' : 'viewer.discordFailed')
        : m.builtin === 'lock' ? t('viewer.lockFailed') : m.reason === 'no-device' && m.name ? t('viewer.outputMissing', { name: m.name }) : t('viewer.builtinFailed'));
    }
    if (m.type === 'error' && m.code === 'pointer-failed') showToast(t('viewer.pointerFailed'));
    if (m.type === 'error' && m.code === 'connector-missing') showToast(t('viewer.connectorMissing', { name: m.name || '?' }));
    if (m.type === 'error' && m.code === 'connector-failed') {
      showToast(t({ notRunning: 'viewer.connectorNotRunning', timeout: 'viewer.connectorTimeout' }[m.reason] || 'viewer.connectorFailed', { name: m.name || '?' }));
    }
  };
  ws.onclose = (e) => {
    authed = false;
    held.clear();
    $('focusbar').hidden = true;
    if (e.code === 4001) {
      if (mode.token) {
        // The PC no longer knows this device (revoked, or its data was reset), or this tablet moved
        // to the fixed address and its token here was replaced
        localStorage.removeItem(TOKEN_KEY);
        if (pendingPair) return connect({ pairToken: pendingPair });
        return showMovedOrRevoked();
      }
      if (mode.moveToken) {
        // The move token expired or was used: this address may know the tablet already
        const token = localStorage.getItem(TOKEN_KEY);
        if (token) return connect({ token });
        return showLock(t('viewer.moveExpired'));
      }
      pendingPair = null;
      return showLock(mode.pairToken
        ? t('viewer.qrUsed')
        : t('viewer.codeWrong'));
    }
    if (e.code === 4009 && mode.token) {
      // Another LibreShard answers at this address (it took the fixed name while this tablet's PC
      // was off, or that PC's data was reset). The token stays: it works again once its PC answers
      // here, which is retried quietly. A QR scanned for this other PC pairs with it instead.
      if (pendingPair) return connect({ pairToken: pendingPair });
      if (!$('lock').classList.contains('on') || $('msg').textContent !== t('viewer.otherPc')) showLock(t('viewer.otherPc'));
      retryTimer = setTimeout(() => connect({ token: mode.token }), OTHER_PC_RETRY_MS);
      return;
    }
    if (e.code === 4003) {
      pendingPair = null;
      return showLock(t('viewer.rejected'));
    }
    if (e.code === 4029) {
      pendingPair = null;
      return showLock(t('viewer.tooMany', { seconds: (lastError && lastError.retryAfter) || 30 }));
    }
    // Connection lost: a paired device keeps retrying; a pairing attempt goes back to the lock screen
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) {
      $('offline').hidden = false;
      retryTimer = setTimeout(() => connect({ token }), 1500);
    } else {
      showLock(t('viewer.noConnection'));
    }
  };
}

$('pairForm').onsubmit = (e) => {
  e.preventDefault();
  const code = $('code').value.replace(/\D/g, '');
  if (code.length !== 6) {
    $('msg').textContent = t('viewer.codeLength');
    return;
  }
  connect({ code });
};

/* ---------- Notices ---------- */
let toastTimer;
// action (optional): { label, run } adds a button; the notice then stays longer
function showToast(text, action) {
  const el = $('toast');
  el.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.className = 'toast-action';
    b.textContent = action.label;
    b.onclick = () => { hideToast(); action.run(); };
    el.append(b);
  }
  el.hidden = false;
  document.body.classList.add('toasting'); // the live indicator sits at the same spot
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 9000 : 4500);
}

function hideToast() {
  $('toast').hidden = true;
  document.body.classList.remove('toasting');
}

/* ---------- Panel bar (Linux "This PC" panel) ---------- */
// There the panel window has no frame, and its preload offers this instead: the bar moves the window,
// the corner resizes it and the button closes it. The PC reads the cursor itself; the page only says
// when a drag starts, goes on and ends.
const panelApi = embedded ? window.libreshardPanel : undefined;
if (panelApi) {
  document.body.classList.add('panel-bar');
  $('panelBar').hidden = $('panelGrip').hidden = false;
  $('panelClose').onclick = () => panelApi.close();
  const dragWith = (el, kind) => {
    let frame = 0;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      el.setPointerCapture(e.pointerId);
      panelApi.gesture(kind, 'start');
    });
    el.addEventListener('pointermove', (e) => {
      if (frame || !el.hasPointerCapture(e.pointerId)) return;
      frame = requestAnimationFrame(() => { frame = 0; panelApi.gesture(kind, 'update'); });
    });
    const end = (e) => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      el.releasePointerCapture(e.pointerId);
      panelApi.gesture(kind, 'end');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };
  dragWith($('panelDrag'), 'move');
  dragWith($('panelGrip'), 'resize');
}

/* ---------- Full screen ---------- */
// iPhone has no Fullscreen API: the option is hidden there
const fsSupported = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);

// Both must run inside the user's tap: browsers refuse full screen (and the wake video) otherwise
function toggleFullscreen() {
  if (!isFullscreen()) return enterFullscreen(true);
  keepAwake(false);
  const p = (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  if (p && p.catch) p.catch(() => keepAwake(isFullscreen()));
}

// report: say so if the browser refuses (the automatic entry from the menu stays quiet)
function enterFullscreen(report) {
  if (!fsSupported || isFullscreen()) return;
  const root = document.documentElement;
  keepAwake(true);
  const p = (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
  if (p && p.catch) p.catch(() => {
    keepAwake(isFullscreen());
    if (report) showToast(t('viewer.fullscreenFailed'));
  });
}

/* ---------- Version ---------- */
// The PC may update while this page stays open: every sign-in (reconnections included) says the PC's
// version, and if it isn't the one that served this page, the tablet offers to reload. Never on its
// own: the user may be in the middle of using a shard.
function checkVersion(pcVersion) {
  if (!pcVersion || !pageVersion || pcVersion === pageVersion || updateShown) return;
  updateShown = true;
  $('updateBanner').hidden = false;
  showToast(t('viewer.updateAvailable'), { label: t('viewer.reload'), run: () => location.reload() });
}
$('updateReload').onclick = () => location.reload();

/* ---------- This device's settings ---------- */
// Open shards full screen when picked from the menu: on by default, only the opt-out is stored
const AUTO_FS_KEY = 'auto-fullscreen';
const autoFullscreen = () => !embedded && localStorage.getItem(AUTO_FS_KEY) !== 'off';

// A short vibration on each press: on by default where the browser can vibrate (not Safari on iPad,
// not Firefox on Android). Pairing and block notices always vibrate: they're warnings.
const VIBRATE_KEY = 'vibrate';
const canVibrate = !embedded && typeof navigator.vibrate === 'function';
const vibrateOnPress = () => canVibrate && localStorage.getItem(VIBRATE_KEY) !== 'off';

// The floating button: corner ('tl', 'tr', 'bl', 'br'), larger size, and fading when not in use.
// Only what differs from the default is stored. The This PC panel can't open this sheet, so it
// always gets the defaults.
const FAB_CORNERS = ['tl', 'tr', 'bl', 'br'];
const FAB_KEYS = { corner: 'fab-corner', large: 'fab-large', fade: 'fab-fade' };
const FAB_FADE_MS = 3000;
function fabSettings() {
  if (embedded) return { corner: 'tl', large: false, fade: false };
  const corner = localStorage.getItem(FAB_KEYS.corner);
  return {
    corner: FAB_CORNERS.includes(corner) ? corner : 'tl',
    large: localStorage.getItem(FAB_KEYS.large) === 'on',
    fade: localStorage.getItem(FAB_KEYS.fade) === 'on',
  };
}
// What the shard must leave clear, passed in its URL: the corner and its size in px (the button's
// 10 px margin, its size and some room around it). Read by shard-api.js as Shard.corner/cornerSize.
const cornerQuery = () => {
  const f = fabSettings();
  return 'corner=' + f.corner + '&cornerSize=' + (f.large ? 76 : 64);
};
function applyFab() {
  const f = fabSettings();
  const stage = $('stage');
  for (const c of FAB_CORNERS) stage.classList.toggle('fab-' + c, c === f.corner && c !== 'tl');
  stage.classList.toggle('fab-large', f.large);
  wakeFab();
}
// Shows the button fully, and with auto-hide on, fades it again after a while untouched. Taps
// inside the shard never reach this page, so "untouched" means the button itself.
let fadeTimer;
function wakeFab() {
  clearTimeout(fadeTimer);
  $('fab').classList.remove('faded');
  if (fabSettings().fade && $('panel').hidden) fadeTimer = setTimeout(() => $('fab').classList.add('faded'), FAB_FADE_MS);
}
const storeFlag = (key, on) => (on ? localStorage.setItem(key, 'on') : localStorage.removeItem(key));

// Auto-switch: open the shard made for the app in front on the PC. Off by default. The PC decides
// when that app changes and sends 'switch'; with no shard for it, the tablet stays where it is.
const AUTO_SWITCH_KEY = 'auto-switch';
const autoSwitchOn = () => !embedded && localStorage.getItem(AUTO_SWITCH_KEY) === 'on';
const sendAutoSwitch = () => send({ type: 'auto-switch', on: autoSwitchOn() });
// The shard to open when the page loads with none in its address ('' or missing: the menu). Only on
// the first sign-in: a reconnection keeps whatever is on screen.
const START_KEY = 'start-shard';
function firstRoute() {
  const id = embedded ? null : localStorage.getItem(START_KEY);
  if (!location.hash && id && shards.some((s) => s.id === id)) location.hash = id; // hashchange routes
  else route();
}

// A switch waits while the user is busy here (keys held, the floating menu or this sheet open, a
// search being typed) and happens as soon as they're done. A newer one replaces it.
const SWITCH_RETRY_MS = 300;
let pendingSwitch = null;
let switchTimer = null;
const busy = () => held.size > 0 || !$('panel').hidden || !$('devSheet').hidden || document.activeElement === $('search');
function requestSwitch(id) {
  pendingSwitch = id;
  if (!trySwitch() && !switchTimer) switchTimer = setInterval(trySwitch, SWITCH_RETRY_MS);
}
function trySwitch() {
  if (busy()) return false;
  clearInterval(switchTimer);
  switchTimer = null;
  const id = pendingSwitch;
  pendingSwitch = null;
  // The This PC panel only gets 'switch' while the PC's own setting is on
  if ((embedded || autoSwitchOn()) && id !== current && shards.some((s) => s.id === id)) location.hash = id;
  return true;
}

function setDeviceSheet(open) {
  $('devSheet').hidden = $('devScrim').hidden = !open;
  $('devBtn').setAttribute('aria-expanded', String(open));
  if (open) {
    $('autoFs').checked = autoFullscreen();
    $('vibrate').checked = vibrateOnPress();
    $('autoSwitch').checked = autoSwitchOn();
    const start = localStorage.getItem(START_KEY);
    $('startShard').replaceChildren(...[['', t('viewer.startMenu')], ...shards.map((s) => [s.id, label(s)])].map(([value, text]) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = text;
      return o;
    }));
    $('startShard').value = shards.some((s) => s.id === start) ? start : '';
    const f = fabSettings();
    $('fabCorner').value = f.corner;
    $('fabCornerHint').hidden = f.corner === 'tl';
    $('fabLarge').checked = f.large;
    $('fabFade').checked = f.fade;
    $('devVersion').textContent = pageVersion ? t('viewer.version', { version: pageVersion }) : '';
  }
}
$('devBtn').onclick = () => setDeviceSheet($('devSheet').hidden);
$('devScrim').onclick = () => setDeviceSheet(false);
$('autoFs').onchange = (e) => {
  if (e.target.checked) localStorage.removeItem(AUTO_FS_KEY); else localStorage.setItem(AUTO_FS_KEY, 'off');
};
$('vibrate').onchange = (e) => {
  if (e.target.checked) localStorage.removeItem(VIBRATE_KEY); else localStorage.setItem(VIBRATE_KEY, 'off');
};
$('autoSwitch').onchange = (e) => { storeFlag(AUTO_SWITCH_KEY, e.target.checked); sendAutoSwitch(); };
$('startShard').onchange = (e) => {
  if (e.target.value) localStorage.setItem(START_KEY, e.target.value); else localStorage.removeItem(START_KEY);
};
// The sheet only opens from the menu, so a shard opened next gets the new corner in its URL
$('fabCorner').onchange = (e) => {
  if (e.target.value === 'tl') localStorage.removeItem(FAB_KEYS.corner); else localStorage.setItem(FAB_KEYS.corner, e.target.value);
  $('fabCornerHint').hidden = e.target.value === 'tl';
  applyFab();
};
$('fabLarge').onchange = (e) => { storeFlag(FAB_KEYS.large, e.target.checked); applyFab(); };
$('fabFade').onchange = (e) => { storeFlag(FAB_KEYS.fade, e.target.checked); applyFab(); };
// The sheet always shows the version; each setting only where it can work
$('devBtn').hidden = embedded;
$('autoFsRow').hidden = !fsSupported;
$('vibrateRow').hidden = !canVibrate;

// Fills a button with the icon and text for the current state
function fillFsButton(b) {
  const on = isFullscreen();
  b.innerHTML = on ? FS_OFF_SVG : FS_ON_SVG;
  b.append(on ? t('viewer.fullscreenExit') : t('viewer.fullscreen'));
}

function updateFs() {
  if (!isFullscreen()) keepAwake(false);
  $('fsMenu').hidden = !fsSupported;
  if (fsSupported) fillFsButton($('fsMenu'));
  if (current) renderPanel();
}

/* ---------- Keep the screen on (while in full screen) ---------- */
// navigator.wakeLock only exists in secure contexts (HTTPS or localhost). The tablet uses
// http://IP, so there the classic trick is used: a silent 2 s video on a loop.
// It must start inside the user's tap, which is why keepAwake(true) is called from toggleFullscreen.
let wakeLock = null, wakeVideo = null;
async function keepAwake(on) {
  if (embedded) return; // the PC manages its own screen
  if (!on) {
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    if (wakeVideo) wakeVideo.pause();
    return;
  }
  if ('wakeLock' in navigator) {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
      return;
    } catch {}
  }
  if (!wakeVideo) {
    wakeVideo = document.createElement('video');
    wakeVideo.src = '/nosleep.webm';
    wakeVideo.loop = true;
    wakeVideo.playsInline = true;
    wakeVideo.setAttribute('playsinline', '');
  }
  wakeVideo.play().catch(() => {});
}
// The system drops the wake lock when the page is hidden: take it back on return if still in full screen
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && isFullscreen() && !wakeLock) keepAwake(true);
});

$('fsMenu').onclick = toggleFullscreen;
document.addEventListener('fullscreenchange', updateFs);
document.addEventListener('webkitfullscreenchange', updateFs);
stringsReady.then(updateFs);

/* ---------- Shard list and main menu ---------- */
function favoriteMark(s) {
  if (!s.favorite) return null;
  const star = document.createElement('span');
  star.className = 'fav';
  star.textContent = '★';
  star.title = t('viewer.favorite');
  star.setAttribute('aria-label', t('viewer.favorite'));
  return star;
}

function iconEl(s) {
  const d = document.createElement('span');
  d.className = 'ico';
  d.textContent = s.icon ? [...String(s.icon)].slice(0, 2).join('') : label(s).trim().charAt(0).toUpperCase();
  return d;
}

// Opening a shard from the menu: full screen first (it must happen inside the tap), then the shard
function openFromMenu(s) {
  if (autoFullscreen()) enterFullscreen(false);
  location.hash = s.id;
}

/* Recent shards: the last ones opened on this tablet, kept only here */
const RECENT_KEY = 'recent';
const RECENT_MAX = 4;
function recentIds() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}
function rememberRecent(id) {
  const list = [id, ...recentIds().filter((x) => x !== id)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch {}
}

/* Search and categories. They only show once the list is long enough to need them; the recent row
   only when it isn't just repeating a short list. Nothing here is stored. */
const SEARCH_FROM = 9; // shards
const RECENT_FROM = 5;
const filter = { text: '', tag: '' };
// Without accents or case, so "camara" finds "Cámara"
const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const tagsOf = (s) => (Array.isArray(s.tags) && s.tags.length ? s.tags : ['other']);
const tagName = (tag) => t('gallery.tag.' + tag);
function matches(s) {
  if (filter.tag && !tagsOf(s).includes(filter.tag)) return false;
  if (!filter.text) return true;
  const words = [label(s), s.author, s.description, ...(s.apps || []), ...tagsOf(s).map(tagName)];
  return fold(words.filter(Boolean).join(' ')).includes(fold(filter.text.trim()));
}

$('search').oninput = (e) => { filter.text = e.target.value; renderMenu(); };

function renderChips() {
  // Categories in the order of the gallery's list, only those some shard here has
  const present = new Set(shards.flatMap(tagsOf));
  // The same list as TAGS in manifest.js (this page can't load it)
  const order = ['games', 'streaming', 'creative', 'video', 'audio', 'office', 'development', 'desktop', 'accessibility', 'other'];
  const tags = order.filter((x) => present.has(x));
  if (filter.tag && !present.has(filter.tag)) filter.tag = '';
  $('chips').hidden = tags.length < 2;
  if (tags.length < 2) { filter.tag = ''; return; }
  $('chips').replaceChildren(...[''].concat(tags).map((tag) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.type = 'button';
    b.textContent = tag ? tagName(tag) : t('viewer.allTags');
    b.setAttribute('aria-pressed', String(filter.tag === tag));
    b.onclick = () => { filter.tag = tag; renderMenu(); };
    return b;
  }));
}

function renderRecent(show) {
  const ids = show ? recentIds().filter((id) => shards.some((s) => s.id === id)) : [];
  $('recentBox').hidden = !ids.length;
  $('recent').replaceChildren(...ids.map((id) => {
    const s = shards.find((x) => x.id === id);
    const b = document.createElement('button');
    b.className = 'mini';
    b.type = 'button';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = label(s);
    b.append(iconEl(s), name);
    b.onclick = () => openFromMenu(s);
    return b;
  }));
}

function renderMenu() {
  const list = $('list');
  list.replaceChildren();
  const searchable = shards.length >= SEARCH_FROM;
  $('filters').hidden = !searchable;
  if (searchable) {
    $('search').placeholder = t('viewer.search');
    $('search').setAttribute('aria-label', t('viewer.search'));
    renderChips();
  } else {
    filter.text = filter.tag = '';
    $('search').value = '';
  }
  const filtering = !!(filter.text.trim() || filter.tag);
  renderRecent(shards.length >= RECENT_FROM && !filtering);
  const shown = shards.filter(matches);
  $('empty').hidden = shown.length > 0;
  if (!shards.length) $('empty').textContent = t('viewer.noShards');
  else if (!shown.length) $('empty').textContent = t('viewer.noMatches');
  for (const s of shown) {
    const b = document.createElement('button');
    b.className = 'card';
    b.append(iconEl(s));
    const fav = favoriteMark(s);
    if (fav) b.append(fav);
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = label(s);
    b.append(name);
    if (s.author) {
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = t('viewer.by', { author: String(s.author) });
      b.append(meta);
    }
    if (Array.isArray(s.apps) && s.apps.length) {
      const only = document.createElement('div');
      only.className = 'meta';
      only.textContent = t('viewer.onlyIn', { apps: s.apps.map(String).join(', ') });
      b.append(only);
    }
    if (s.pending) {
      const pending = document.createElement('div');
      pending.className = 'meta warn';
      pending.textContent = t('viewer.pendingPerms');
      b.append(pending);
    }
    if (s.description) {
      const desc = document.createElement('div');
      desc.className = 'desc';
      desc.textContent = String(s.description).slice(0, 120);
      b.append(desc);
    }
    b.onclick = () => openFromMenu(s);
    list.append(b);
  }
}

let session = null; // from the PC on sign-in: the shard list and files are only for paired devices
const loadShards = () => fetch('/api/shards', { headers: { 'X-LibreShard-Session': session || '' } })
  .then((r) => { if (!r.ok) throw new Error(r.status); return r; })
  .then((r) => r.json())
  .then((list) => { shards = list; renderMenu(); })
  .catch(() => {
    $('empty').hidden = false;
    $('empty').textContent = t('viewer.listFailed');
  });

// The PC installed, removed, approved or disabled a shard: refresh the menu, and leave the open
// shard if it's gone
function refreshShards() {
  loadShards().then(() => {
    if (current && !shards.some((s) => s.id === current)) location.hash = '';
    else if (current) { renderPanel(); if (live.asked) watchLive(); }
  });
}

// Back online: shards and settings may have changed while the tablet was away (PC restarted, tab
// frozen in the background…). Refetch the list and give the open shard its current settings.
function resync() {
  return loadShards().then(() => {
    const s = current && shards.find((x) => x.id === current);
    if (current && !s) location.hash = '';
    else if (s) { renderPanel(); onSettings(s.id, s.settings || {}); onActions(s.id, s.actions || {}); }
    route();
  });
}

// While the PC is paused nothing is pressed; a strip says so
function setPaused(on) {
  $('paused').hidden = !on;
  if (on) {
    releaseHeld();
    $('focusbar').hidden = true;
  } else if (current && authed) {
    send({ type: 'open', shard: current }); // the server answers with the current live state
  }
}

/* ---------- Navigation (the hash is the open shard's id) ---------- */
function releaseHeld() {
  for (const up of held.values()) send(up);
  held.clear();
}

function route() {
  if (!authed) return;
  const id = decodeURIComponent(location.hash.slice(1));
  const s = shards.find((x) => x.id === id);
  if (s) showShard(s); else showMenu();
}

// Live indicator: whether the open shard can act with the app that's in front on the PC
function showFocus(m) {
  const bar = $('focusbar');
  // While the PC is paused its own strip says enough
  bar.hidden = m.ok || !$('paused').hidden;
  if (!m.ok) {
    bar.textContent = m.active
      ? t('viewer.focusPaused', { apps: (m.apps || []).join(', '), app: m.active })
      : t('viewer.focusUnknown');
  }
}

// Settings changed on the PC: keep them, and pass them to the open shard
function onSettings(id, values) {
  const s = shards.find((x) => x.id === id);
  if (s) s.settings = values;
  if (id === current) $('frame').contentWindow.postMessage({ __libreshard: true, t: 'settings', values }, '*');
}

// The keys of the shard's actions changed on the PC (the user picked others): pass them on too
function onActions(id, actions) {
  const s = shards.find((x) => x.id === id);
  if (s) s.actions = actions;
  if (id !== current) return;
  $('frame').contentWindow.postMessage({ __libreshard: true, t: 'actions', values: actions }, '*');
  // An action now bound to a target with a state (the microphone, an output) starts the watch
  if (live.asked) watchLive();
}

/* ---------- Live data (permissions.state) ---------- */
// Asked for by the open shard itself (Shard.state, Shard.onState): only then does the PC start
// reading. It sends values only for the shard open here, only the kinds the user approved for it.
const LIVE_ASKS_MAX = 20;
// The PC's own targets whose actions have a state (actions.js STATEFUL_BUILTINS)
const STATEFUL_BUILTINS = ['app-volume', 'audio-output', 'mic-mute', 'discord-mute', 'discord-deafen'];
const freshLive = () => ({ shard: current, asked: false, watching: false, values: null, asks: [] });
let live = freshLive();

// The shard asked: watch, if the user let it read anything (a later approval comes through
// refreshShards, which calls this again)
function watchLive() {
  if (live.shard !== current) live = freshLive();
  live.asked = true;
  const s = shards.find((x) => x.id === current);
  const reads = (list) => Array.isArray(list) && list.length > 0;
  // An action bound to one of the PC's targets with a state (0.8.2) is read without a permission
  const stateful = s && s.actions && Object.values(s.actions).some((a) => a && STATEFUL_BUILTINS.includes(a.builtin));
  if (live.watching || !s || !(reads(s.state) || reads(s.connectors) || stateful)) return false;
  live.watching = true;
  send({ type: 'watch', shard: current });
  return true;
}

// The PC's values as the shard gets them: the cover's hash becomes its image's address, on the
// same address the shard loads from
function liveForShard(values) {
  const out = { ...values };
  if (out.media && typeof out.media === 'object') {
    const hash = out.media.cover;
    out.media = { ...out.media, cover: typeof hash === 'string' && /^[0-9a-f]{16}$/.test(hash) ? '/live/' + session + '/' + encodeURIComponent(current) + '/cover?v=' + hash : null };
  }
  return out;
}

function onLiveState(m) {
  if (!current || m.shard !== current || live.shard !== current) return;
  live.values = liveForShard(m.values && typeof m.values === 'object' ? m.values : {});
  const frame = $('frame').contentWindow;
  if (!frame) return;
  for (const id of live.asks) frame.postMessage({ __libreshard: true, t: 'state', id, values: live.values }, '*');
  live.asks = [];
  frame.postMessage({ __libreshard: true, t: 'state', values: live.values }, '*');
}

// Shards load from the PC's IP that this connection reached, when the page was opened by another
// address (the fixed name): each new connection to a .local name may cost Android ~0.7 s to look it
// up, and a shard's iframe would look it up again. Only a private IPv4 address and a numeric port are
// accepted, rebuilt from their numbers; '' loads shards from the page's own address.
let shardOrigin = '';
function shardOriginFrom(value) {
  let u;
  try { u = new URL(String(value)); } catch { return ''; }
  const parts = u.hostname.split('.').map((p) => (/^[0-9]{1,3}$/.test(p) ? Number(p) : NaN));
  const port = parseInt(u.port || '80', 10);
  if (u.protocol !== 'http:' || parts.length !== 4 || !parts.every((n) => n >= 0 && n <= 255) || !(port > 0 && port < 65536)) return '';
  const [a, b] = parts;
  const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  const origin = `http://${parts.join('.')}:${port}`;
  return isPrivate && origin !== location.origin ? origin : '';
}
const shardUrl = (id) => shardOrigin + '/s/' + session + '/' + id + '/index.html?' + shardQuery + '&' + cornerQuery();

// Development mode: a linked shard's files changed on the PC
function reloadShard() {
  $('frame').src = shardUrl(current) + '&v=' + Date.now();
}

function showMenu() {
  releaseHeld();
  current = null;
  live = freshLive();
  closePanel();
  $('frame').src = 'about:blank'; // unloads the shard
  $('focusbar').hidden = true;
  send({ type: 'open', shard: null });
  $('stage').hidden = true;
  $('menu').hidden = false;
  renderMenu(); // the recent row may have changed
}

function showShard(s) {
  if (current === s.id && !$('stage').hidden) return;
  releaseHeld();
  current = s.id;
  live = freshLive();
  rememberRecent(s.id);
  closePanel();
  setDeviceSheet(false);
  $('menu').hidden = true;
  $('stage').hidden = false;
  $('frame').title = label(s);
  applyZoom();
  $('frame').src = shardUrl(s.id);
  $('focusbar').hidden = true;
  send({ type: 'open', shard: s.id });
  renderPanel();
  wakeFab(); // fully visible on arrival, so the user sees where it is
}

window.addEventListener('hashchange', route);

/* ---------- Shard zoom (saved per shard) ---------- */
const ZOOM_MIN = 0.5, ZOOM_MAX = 2, ZOOM_STEP = 0.1;
const getZoom = () => Number(localStorage.getItem('zoom:' + current)) || 1;
function applyZoom() { $('frame').style.setProperty('--zoom', getZoom()); }
function setZoom(z) {
  z = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 10) / 10;
  if (z === 1) localStorage.removeItem('zoom:' + current); else localStorage.setItem('zoom:' + current, z);
  applyZoom();
  renderPanel();
}

/* ---------- Floating button and panel ---------- */
function renderPanel() {
  const p = $('panel');
  p.replaceChildren();

  const back = document.createElement('button');
  back.className = 'item';
  back.innerHTML = BACK_SVG;
  back.append(t('viewer.mainMenu'));
  back.onclick = () => { location.hash = ''; };
  p.append(back);

  if (fsSupported) {
    const fs = document.createElement('button');
    fs.className = 'item';
    fillFsButton(fs);
    fs.onclick = () => { closePanel(); toggleFullscreen(); };
    p.append(fs);
  }

  // Zoom doesn't close the panel, so it can be adjusted several times in a row
  const z = getZoom();
  const zoom = document.createElement('div');
  zoom.className = 'zoom';
  const zl = document.createElement('span');
  zl.className = 'zl';
  zl.innerHTML = ZOOM_SVG;
  zl.append(t('viewer.zoom'));
  const minus = document.createElement('button');
  minus.textContent = '−';
  minus.setAttribute('aria-label', t('viewer.zoomOut'));
  minus.disabled = z <= ZOOM_MIN;
  minus.onclick = () => setZoom(z - ZOOM_STEP);
  const out = document.createElement('output');
  out.textContent = Math.round(z * 100) + '%';
  out.onclick = () => setZoom(1); // tapping the percentage resets it to 100%
  const plus = document.createElement('button');
  plus.textContent = '+';
  plus.setAttribute('aria-label', t('viewer.zoomIn'));
  plus.disabled = z >= ZOOM_MAX;
  plus.onclick = () => setZoom(z + ZOOM_STEP);
  zoom.append(zl, minus, out, plus);
  p.append(zoom);

  const others = shards.filter((s) => s.id !== current);
  if (others.length) {
    const sep = document.createElement('div');
    sep.className = 'sep';
    const hd = document.createElement('div');
    hd.className = 'hd';
    hd.textContent = t('viewer.switchTo');
    p.append(sep, hd);
    for (const s of others) {
      const b = document.createElement('button');
      b.className = 'item';
      b.append(iconEl(s));
      b.append(label(s));
      b.onclick = () => { location.hash = s.id; };
      p.append(b);
    }
  }
}

function setPanel(open) {
  $('panel').hidden = !open;
  $('scrim').hidden = !open;
  $('fab').setAttribute('aria-expanded', String(open));
  wakeFab();
}
function closePanel() { setPanel(false); }

$('fab').onclick = () => setPanel($('panel').hidden);
applyFab();
$('scrim').onclick = closePanel;
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closePanel(); setDeviceSheet(false); }
});

/* ---------- Sound on tap ---------- */
// Set on the PC (Ajustes). "On the tablet": each press sounds here at once, without waiting for the
// PC, made with Web Audio (tap-sounds.js). Never on the This PC panel: there the PC is the tablet,
// and "on the PC" covers it. Nothing while the PC is paused.
const TAP = window.LS_TAP_SOUNDS;
const tapName = (v) => (v === 'none' || (TAP && TAP.NAMES.includes(v)) ? v : null);
let tapSound = { where: 'none', sound: 'tap', volume: 1 };
function setTapSound(v) {
  if (!v || typeof v !== 'object') return;
  tapSound = {
    where: ['none', 'pc', 'tablet'].includes(v.where) ? v.where : 'none',
    sound: tapName(v.sound) && v.sound !== 'none' ? v.sound : 'tap',
    volume: typeof v.volume === 'number' && v.volume >= 0 && v.volume <= 1 ? v.volume : 1,
  };
}
// Made on the first sound. Browsers only let a page play after the user touched it; a tap in the
// shard's frame counts for this page too.
let audio = null;
function audioContext() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!audio && AC) audio = new AC();
  if (audio && audio.state === 'suspended') audio.resume().catch(() => {});
  return audio;
}
// The button's own sound wins over the shard's, which wins over the general one
function playTap(d) {
  if (embedded || tapSound.where !== 'tablet' || !TAP || !$('paused').hidden) return;
  const s = shards.find((x) => x.id === current);
  const sound = tapName(d.tapSound) || (s && tapName(s.tapSound)) || tapSound.sound;
  if (sound === 'none') return;
  const ctx = audioContext();
  if (ctx) TAP.play(ctx, sound, { volume: tapSound.volume, variant: d.long === true ? 'long' : d.double === true ? 'double' : undefined });
}

/* ---------- Shard → PC bridge ---------- */
const DATA_MAX = 64 * 1024; // limit on the data each shard can save
const ALARM_MS = 3000;
let lastAlarm = 0;

window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || !d.__shard || !current || e.source !== $('frame').contentWindow) return;

  // Shard storage: the iframe has no localStorage of its own (opaque origin), so the viewer
  // stores a string for it under its id. The id comes from `current`, never from the message.
  if (d.t === 'save' && typeof d.data === 'string' && d.data.length <= DATA_MAX) {
    try { localStorage.setItem('shard-data:' + current, d.data); } catch {}
    return;
  }
  if (d.t === 'load') {
    e.source.postMessage({ __libreshard: true, t: 'data', id: d.id, data: localStorage.getItem('shard-data:' + current) }, '*');
    return;
  }
  if (d.t === 'settings' || d.t === 'actions') {
    const s = shards.find((x) => x.id === current);
    e.source.postMessage({ __libreshard: true, t: d.t, id: d.id, values: (s && s[d.t]) || {} }, '*');
    return;
  }

  // Live data: Shard.state() answers with the values once they're here; Shard.onState() only watches
  if (d.t === 'state' || d.t === 'watch') {
    const watching = watchLive() || live.watching;
    if (d.t !== 'state' || typeof d.id !== 'number') return;
    if (!watching) e.source.postMessage({ __libreshard: true, t: 'state', id: d.id, values: {} }, '*');
    else if (live.values) e.source.postMessage({ __libreshard: true, t: 'state', id: d.id, values: live.values }, '*');
    else if (live.asks.length < LIVE_ASKS_MAX) live.asks.push(d.id);
    return;
  }

  // Shard.vibrate(): a press's pulse if the user wants those; an alarm always, but not more often
  // than every ALARM_MS, so a shard can't keep the tablet buzzing
  if (d.t === 'vibrate') {
    if (d.kind === 'alarm') {
      if (canVibrate && Date.now() - lastAlarm >= ALARM_MS) { lastAlarm = Date.now(); navigator.vibrate([200, 100, 200, 100, 200]); }
    } else if (vibrateOnPress()) navigator.vibrate(d.kind === 'long' ? 40 : 15);
    return;
  }

  // The mouse (0.7.2): numbers and button names only; the PC checks them again
  if (d.t === 'pointer' || d.t === 'scroll') {
    if (typeof d.dx === 'number' && typeof d.dy === 'number' && Number.isFinite(d.dx) && Number.isFinite(d.dy)) send({ type: d.t, shard: current, dx: d.dx, dy: d.dy });
    return;
  }
  if (d.t === 'click') {
    if (!['left', 'right', 'middle'].includes(d.button)) return;
    const phase = d.phase === 'down' || d.phase === 'up' ? d.phase : undefined;
    const msg = { type: 'click', shard: current, button: d.button };
    send(phase ? { ...msg, phase } : msg);
    // A button held down (a drag) is let go like a held key: leaving the shard, the screen off…
    const key = current + '|b|' + d.button;
    if (phase === 'down') held.set(key, { ...msg, phase: 'up' });
    if (phase === 'up') held.delete(key);
    return;
  }
  // A value action (Shard.set, a [data-action-value] slider): the PC checks it against the action
  if (d.t === 'set') {
    const fits = typeof d.value === 'number' ? Number.isFinite(d.value) : typeof d.value === 'string' && d.value.length > 0 && d.value.length <= 200;
    if (typeof d.action === 'string' && fits) send({ type: 'set', shard: current, action: d.action, value: d.value });
    return;
  }

  // Keys, or one of the shard's actions (the PC knows its keys)
  if (!['press', 'down', 'up'].includes(d.t)) return;
  const byAction = typeof d.action === 'string';
  if (!byAction && typeof d.keys !== 'string') return;
  const msg = byAction ? { shard: current, action: d.action } : { shard: current, keys: d.keys };
  const key = current + (byAction ? '|a|' + d.action : '|k|' + d.keys);
  if (d.t === 'down') held.set(key, { type: 'up', ...msg });
  if (d.t === 'up') held.delete(key);
  // A long press gets a longer pulse: the finger is still down, waiting to feel it
  if (d.t !== 'up' && vibrateOnPress()) navigator.vibrate(d.long === true ? 40 : 15);
  // The sound on tap: here, or on the PC, which needs the button's choice, the gesture and whether
  // it's a repeat (only a repeating button's first press sounds)
  const extra = {};
  if (d.t !== 'up') {
    if (tapName(d.tapSound)) extra.tapSound = d.tapSound;
    if (d.long === true || d.double === true) extra.gesture = d.long === true ? 'long' : 'double';
    if (d.repeat === true) extra.repeat = true;
    else playTap(d);
  }
  send({ type: d.t, ...msg, ...extra });
});

/* ---------- Moving to the fixed address ---------- */
// A tablet that came in by IP, which may change, can move to the PC's fixed name. The browser keeps
// storage per address, so it carries its own along: the PC holds it with a one-time token
// (/api/move) and gives it back at the new address with the device's new token.
let fixedUrl = null; // from the PC on every sign-in (checked by fixedOrigin); null while it has no fixed name
const MOVE_HINT_KEY = 'move-hint'; // 'off': the menu's notice was dismissed (the sheet still offers it)
const MOVED_KEY = 'moved-to'; // the fixed address this tablet left for (its origin), to explain the old one
const MOVE_CARRY_MAX = 512 * 1024; // characters carried; shards' data beyond it stays behind
const MOVE_CHECK_MS = 5000;
// Only the names mdns.js answers (net.js FIXED_NAME) and a numeric port: the viewer never fetches or
// opens any other address it is given
const FIXED_NAMES = ['libreshard.local', ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `libreshard-${n}.local`)];
function fixedOrigin(value) {
  let u;
  try { u = new URL(String(value)); } catch { return null; }
  const name = FIXED_NAMES.find((n) => n === u.hostname);
  const port = parseInt(u.port || '80', 10);
  if (u.protocol !== 'http:' || !name || !(port > 0 && port < 65536)) return null;
  return `http://${name}:${port}`;
}
const movable = () => !embedded && !!fixedUrl && new URL(fixedUrl).host !== location.host;
const fixedHost = () => new URL(fixedUrl).host;

function updateMove() {
  const can = movable();
  $('moveRow').hidden = !can;
  $('moveBanner').hidden = !can || localStorage.getItem(MOVE_HINT_KEY) === 'off';
  if (!can) return;
  $('moveBannerText').textContent = t('viewer.moveBanner', { address: fixedHost() });
  $('moveText').textContent = t('viewer.moveText', { address: fixedHost() });
}

// Settings first, then the shards' saved data while it fits. Never the device token.
function carryStorage() {
  const keys = Object.keys(localStorage).filter((k) => ![TOKEN_KEY, PC_KEY, MOVE_HINT_KEY, MOVED_KEY].includes(k))
    .sort((a, b) => a.startsWith('shard-data:') - b.startsWith('shard-data:'));
  const carry = {};
  let size = 0;
  for (const k of keys) {
    const v = localStorage.getItem(k);
    if (v === null || size + k.length + v.length > MOVE_CARRY_MAX) continue;
    carry[k] = v;
    size += k.length + v.length;
  }
  return carry;
}

// The token here no longer works: either this tablet moved to the fixed address (then a link
// takes it there) or the PC forgot it
function showMovedOrRevoked() {
  const origin = fixedOrigin(localStorage.getItem(MOVED_KEY));
  if (!origin) return showLock(t('viewer.revoked'));
  const address = new URL(origin).host;
  showLock(t('viewer.movedAway', { address }));
  $('movedLink').href = origin + '/';
  $('movedLink').textContent = t('viewer.movedOpen', { address });
  $('movedLink').hidden = false;
}

function applyCarry(carry) {
  if (!carry || typeof carry !== 'object') return;
  for (const [k, v] of Object.entries(carry)) {
    if (typeof v !== 'string' || [TOKEN_KEY, PC_KEY, MOVE_HINT_KEY, MOVED_KEY].includes(k)) continue;
    try { localStorage.setItem(k, v); } catch {}
  }
}

// Some networks and older Android versions don't resolve .local names: check before leaving, so
// the tablet never lands on the browser's error page
async function fixedReachable() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), MOVE_CHECK_MS);
  try {
    await fetch(fixedUrl + '/api/strings', { mode: 'no-cors', cache: 'no-store', signal: ctl.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

let moving = false;
function setMoving(on) {
  moving = on;
  for (const id of ['moveBtn', 'moveBannerBtn']) {
    $(id).disabled = on;
    $(id).textContent = t(on ? 'viewer.moveChecking' : 'viewer.moveUse');
  }
}

async function moveToFixed() {
  if (moving || !movable()) return;
  setMoving(true);
  const address = fixedHost();
  if (!(await fixedReachable())) {
    setMoving(false);
    return showToast(t('viewer.moveNotFound', { address }));
  }
  try {
    const r = await fetch('/api/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-LibreShard-Session': session || '' },
      body: JSON.stringify({ carry: carryStorage() }),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    // Only the token is taken from the answer: the address is the one checked above
    const token = new URL((await r.json()).url).searchParams.get('move');
    if (!token) throw new Error('no token');
    localStorage.setItem(MOVED_KEY, fixedUrl);
    releaseHeld();
    location.href = fixedUrl + '/?move=' + encodeURIComponent(token);
  } catch {
    setMoving(false);
    showToast(t('viewer.moveFailed'));
  }
}
$('moveBtn').onclick = moveToFixed;
$('moveBannerBtn').onclick = moveToFixed;
$('moveLater').onclick = () => { localStorage.setItem(MOVE_HINT_KEY, 'off'); updateMove(); };

// If the screen turns off or the user switches apps, release anything held
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseHeld(); });
window.addEventListener('pagehide', releaseHeld);

/* ---------- Startup ---------- */
// The QR carries a one-time pairing token: take it and remove it from the address bar
const params = new URLSearchParams(location.search);
const qrToken = params.get('pair');
const moveToken = params.get('move');
if (params.has('pair') || params.has('move')) history.replaceState(null, '', location.pathname + location.hash);
const savedToken = localStorage.getItem(TOKEN_KEY);
stringsReady.then(() => {
  if (moveToken) {
    connect({ moveToken });
  } else if (savedToken) {
    pendingPair = qrToken;
    connect({ token: savedToken });
  } else if (qrToken) {
    connect({ pairToken: qrToken });
  } else {
    showLock('');
  }
});
