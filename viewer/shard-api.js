// Injected into every shard. It never talks to the PC directly: it only messages the viewer.
(() => {
  const post = (msg) => parent.postMessage(Object.assign({ __shard: true }, msg), '*');
  // opts.tapSound: the button's own sound on tap ('none', 'tap', 'click' or 'soft'; the viewer and the
  // PC check it). opts.repeat: a repeating button's later presses, which make no sound.
  const extra = (opts) => {
    const o = {};
    if (opts && typeof opts.tapSound === 'string') o.tapSound = opts.tapSound;
    if (opts && opts.repeat === true) o.repeat = true;
    return o;
  };
  const send = (t, keys, opts) => post(Object.assign({ t, keys }, extra(opts)));
  const sendAction = (t, action, opts) => post(Object.assign({ t, action: String(action) }, extra(opts)));

  // Value actions (0.7.2): a slider moves many times a second, so each action sends at most one value
  // every SET_MS, and always the last one. A number, or a text (0.8: one of a connector's options,
  // such as an OBS scene); the PC reads a text of digits as a number for an action that takes one.
  const SET_MS = 50;
  const setters = new Map();
  function setValue(id, value) {
    id = String(id);
    if (typeof value === 'number' ? !Number.isFinite(value) : typeof value !== 'string' || !value || value.length > 200) return;
    let s = setters.get(id);
    if (!s) setters.set(id, s = { last: 0, timer: null, value });
    s.value = value;
    if (s.timer) return;
    const fire = () => { s.timer = null; s.last = Date.now(); post({ t: 'set', action: id, value: s.value }); };
    const wait = s.last + SET_MS - Date.now();
    if (wait <= 0) fire(); else s.timer = setTimeout(fire, wait);
  }

  // The mouse (0.7.2, permissions.pointer). Moves and scrolls add up and go at most every POINTER_MS
  // (about 60 a second), within the PC's limits per message; what doesn't fit, and a move's
  // fraction of a pixel, waits for the next. A button sends what waited first, so it lands where
  // the pointer was taken.
  const POINTER_MS = 16;
  const LIMIT = { pointer: 1000, scroll: 20 };
  const motion = { pointer: { dx: 0, dy: 0, last: 0, timer: null }, scroll: { dx: 0, dy: 0, last: 0, timer: null } };
  const clampTo = (v, max) => Math.max(-max, Math.min(max, v));
  function flushMotion(t) {
    const m = motion[t];
    clearTimeout(m.timer);
    m.timer = null;
    // Moves in whole pixels; scrolls in notches, fractions included
    const whole = t === 'pointer' ? Math.trunc : (v) => Math.round(v * 1000) / 1000;
    const dx = clampTo(whole(m.dx), LIMIT[t]);
    const dy = clampTo(whole(m.dy), LIMIT[t]);
    m.dx -= dx;
    m.dy -= dy;
    if (!dx && !dy) return;
    m.last = Date.now();
    post({ t, dx, dy });
    if (Math.abs(m.dx) >= 1 || Math.abs(m.dy) >= 1) schedule(t);
  }
  function schedule(t) {
    const m = motion[t];
    if (m.timer) return;
    const wait = m.last + POINTER_MS - Date.now();
    if (wait <= 0) flushMotion(t); else m.timer = setTimeout(() => flushMotion(t), wait);
  }
  function addMotion(t, dx, dy) {
    dx = Number(dx);
    dy = Number(dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    motion[t].dx += dx;
    motion[t].dy += dy;
    schedule(t);
  }
  function button(b, phase) {
    b = b === undefined ? 'left' : String(b);
    flushMotion('pointer');
    flushMotion('scroll');
    post(phase ? { t: 'click', button: b, phase } : { t: 'click', button: b });
  }
  const pointerApi = {
    move: (dx, dy) => addMotion('pointer', dx, dy),
    scroll: (dx, dy) => addMotion('scroll', dx, dy),
    click: (b) => button(b),
    down: (b) => button(b, 'down'),
    up: (b) => button(b, 'up'),
  };

  // The viewer's replies to Shard.load(), Shard.settings(), Shard.actions() and Shard.state(), and
  // settings, action keys or live data changed on the PC
  let reqId = 0;
  const waiting = new Map();
  const listeners = { settings: [], actions: [], state: [] };
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== parent || !d || !d.__libreshard) return;
    if (listeners[d.t] && d.id === undefined) {
      for (const cb of listeners[d.t]) { try { cb(d.values || {}); } catch (err) { console.error(err); } }
      return;
    }
    if (d.t !== 'data' && !listeners[d.t]) return;
    // d.id comes from the message: only an id this script is waiting for calls anything
    if (typeof d.id !== 'number' || !waiting.has(d.id)) return;
    const done = waiting.get(d.id);
    waiting.delete(d.id);
    if (typeof done === 'function') done(d.t === 'data' ? d.data : d.values);
  });

  // Asks the viewer and waits for its answer; without a viewer (shard opened on its own) there is none
  function ask(msg, fallback, parseReply) {
    return new Promise((resolve) => {
      const id = ++reqId;
      waiting.set(id, (v) => resolve(parseReply(v)));
      post(Object.assign({ id }, msg));
      setTimeout(() => { if (waiting.delete(id)) resolve(fallback); }, 1500);
    });
  }

  // Language and the PC's system, passed by the viewer in the URL (?lang=es&os=windows)
  const query = new URLSearchParams(location.search);
  const lang = (query.get('lang') || navigator.language || 'en').toLowerCase();
  const platform = query.get('os') || '';

  // The corner the viewer's floating button covers on this device ('tl', 'tr', 'bl' or 'br') and how
  // much room to leave there, in px. libreshard.css reads data-ls-corner and --ls-corner; a shard
  // with its own styles can read Shard.corner and Shard.cornerSize. Opened on its own: top-left, 64.
  const corner = ['tl', 'tr', 'bl', 'br'].includes(query.get('corner')) ? query.get('corner') : 'tl';
  const size = parseInt(query.get('cornerSize'), 10);
  const cornerSize = size >= 64 && size <= 128 ? size : 64;
  document.documentElement.dataset.lsCorner = corner;
  if (cornerSize !== 64) document.documentElement.style.setProperty('--ls-corner', cornerSize + 'px');

  // Optional translations: a shard may define window.SHARD_STRINGS = { en: {...}, es: {...} } (for
  // example in its own strings.js, loaded before this script). Lookup order: exact language, its
  // base ("pt" for "pt-br"), English, then the key itself.
  const dicts = (window.SHARD_STRINGS && typeof window.SHARD_STRINGS === 'object') ? window.SHARD_STRINGS : null;
  const chain = dicts ? [dicts[lang], dicts[lang.split('-')[0]], dicts.en].filter((d) => d && typeof d === 'object') : [];
  function t(key, vars) {
    let s = key;
    for (const d of chain) if (typeof d[key] === 'string') { s = d[key]; break; }
    return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
  }
  // Fills [data-i18n] (text) and [data-i18n-aria] (aria-label) inside root
  function translate(root) {
    if (!chain.length) return;
    root = root || document;
    for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    for (const el of root.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
  }
  if (dicts) {
    const used = [lang, lang.split('-')[0]].find((l) => dicts[l]) || (dicts.en ? 'en' : null);
    if (used) document.documentElement.lang = used;
  }

  window.Shard = {
    lang,
    platform, // 'windows', 'linux', 'mac' or '' when unknown (the shard opened on its own)
    corner, // the corner to leave clear for the floating button: 'tl', 'tr', 'bl' or 'br'
    cornerSize, // and its size in px
    t,
    translate,
    press: (k, opts) => send('press', k, opts),
    hold: (k, opts) => send('down', k, opts),
    release: (k) => send('up', k),
    // The shard's own data (JSON, max 64 KB), stored by the viewer on the tablet.
    // load() returns a promise with the saved data or null.
    save: (data) => post({ t: 'save', data: JSON.stringify(data) }),
    load: () => ask({ t: 'load' }, null, (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } }),
    // The settings the user chose on the PC for this shard (declared in its manifest), as
    // { id: value }. onSettings(cb) calls cb with the new values whenever they change.
    settings: () => ask({ t: 'settings' }, {}, (v) => v || {}),
    onSettings: (cb) => { if (typeof cb === 'function') listeners.settings.push(cb); },
    // Named actions declared in the manifest: the PC decides which keys each one presses
    // opts (press, hold, action, actionDown): { tapSound } for this press's sound on tap
    action: (id, opts) => sendAction('press', id, opts),
    actionDown: (id, opts) => sendAction('down', id, opts),
    actionUp: (id) => sendAction('up', id),
    // A value action (kind "value" in the manifest): the number goes to what the user set on the PC,
    // such as the master volume or a connector's action. The PC checks it against the action's min,
    // max and step. An action with "options" takes a text instead, one of a connector's list.
    // A connector's state (permissions.connectors) comes with state() and onState() below.
    set: setValue,
    // The mouse, for a shard with permissions.pointer: move(dx, dy) in pixels (right and down are
    // positive), scroll(dx, dy) in wheel notches (down and right are positive; fractions add up),
    // click(button), down(button) and up(button), with 'left' (the default), 'right' or 'middle'
    pointer: pointerApi,
    // The keys of each action right now, as { id: { keys: 'ctrl+f13' } }, or null for an action
    // that presses nothing (unassigned, or waiting for approval). onActions(cb) calls cb when they change.
    actions: () => ask({ t: 'actions' }, {}, (v) => v || {}),
    onActions: (cb) => { if (typeof cb === 'function') listeners.actions.push(cb); },
    // Live data from the PC, for the kinds in the manifest's permissions.state that the user approved:
    // { volume: { level, muted }, media: { title, artist, album, status, cover }, system: { cpu, ram },
    // app: { name } }, each null while unknown. With permissions.connectors, also connectors: { id:
    // { what the connector publishes } } and connectorStatus: { id: 'connected' | 'connecting' |
    // 'disconnected' | 'error' | 'running' | 'starting' | 'restarting' | 'crashed' | 'stopped' |
    // 'disabled' | 'missing' }. state() waits for the first values; onState(cb) calls cb with all of
    // them whenever one changes (at most 4 times a second).
    state: () => ask({ t: 'state' }, {}, (v) => v || {}),
    onState: (cb) => {
      if (typeof cb !== 'function') return;
      listeners.state.push(cb);
      post({ t: 'watch' });
    },
    // A pulse on the tablet (the shard's frame can't vibrate it itself). vibrate() is a press's
    // short one and vibrate('long') a long press's: both follow the user's "vibrate on press".
    // vibrate('alarm') is for something that ended on its own, such as a timer: the viewer gives at
    // most one every few seconds.
    vibrate: (kind) => post({ t: 'vibrate', kind: kind === 'alarm' || kind === 'long' ? kind : 'tap' }),
  };

  // data-scroll: a finger dragged inside the element scrolls the PC, as it scrolls a page on the
  // tablet (dragging up scrolls down). Its value is how many px make one wheel notch (40 if empty);
  // a negative one scrolls the other way (dragging up scrolls up).
  const scrolling = new Map(); // pointerId → { x, y, px }
  document.addEventListener('pointerdown', (e) => {
    const el = e.target && e.target.closest && e.target.closest('[data-scroll]');
    if (!el) return;
    const px = Number(el.dataset.scroll) ? Number(el.dataset.scroll) : 40;
    scrolling.set(e.pointerId, { x: e.clientX, y: e.clientY, px });
    if (el.setPointerCapture) { try { el.setPointerCapture(e.pointerId); } catch { /* not capturable */ } }
  });
  document.addEventListener('pointermove', (e) => {
    const s = scrolling.get(e.pointerId);
    if (!s) return;
    pointerApi.scroll(-(e.clientX - s.x) / s.px, -(e.clientY - s.y) / s.px);
    s.x = e.clientX;
    s.y = e.clientY;
  });
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, (e) => scrolling.delete(e.pointerId));

  // <input type="range" data-action-value="vol">: each move sets that value action
  document.addEventListener('input', (e) => {
    const el = e.target && e.target.closest && e.target.closest('[data-action-value]');
    if (el) setValue(el.dataset.actionValue, el.value);
  });

  // A button presses keys (data-key) or an action (data-action, which wins if it has both)
  const TAP = '[data-key],[data-action]';
  const isTap = (el) => el.hasAttribute('data-key') || el.hasAttribute('data-action');
  // data-tap-sound: the button's own sound on tap ('none', 'tap', 'click' or 'soft')
  const own = (el, more) => Object.assign(el.dataset.tapSound ? { tapSound: el.dataset.tapSound } : {}, more);
  const tap = (el, more) => (el.hasAttribute('data-action') ? Shard.action(el.dataset.action, own(el, more)) : Shard.press(el.dataset.key, own(el, more)));

  // Gestures (0.7.0) on a button that presses, or on one that only has gestures:
  // data-long-action / data-long-key when the finger stays LONG_MS on it, and data-double-action /
  // data-double-key for two taps within DOUBLE_MS. A button with a double tap waits DOUBLE_MS before
  // its single tap; the others don't change. They make no sense where the finger staying down
  // already means something: on [data-hold], [data-action-hold] and [data-repeat] they are ignored,
  // with a warning in the console. Each gesture is one press of its keys or action.
  const LONG_MS = 500;
  const DOUBLE_MS = 250;
  const MOVE_PX = 10; // a finger that moves this far is scrolling or swiping, not pressing long
  const GESTURE = '[data-long-action],[data-long-key],[data-double-action],[data-double-key]';
  const BUTTON = TAP + ',' + GESTURE;
  const hasGesture = (el, g) => el.hasAttribute(`data-${g}-action`) || el.hasAttribute(`data-${g}-key`);
  const warned = new WeakSet();
  // { long, double } for a button whose gestures apply, or null
  function gesturesOf(el) {
    const long = hasGesture(el, 'long');
    const double = hasGesture(el, 'double');
    if (!long && !double) return null;
    if (el.hasAttribute('data-hold') || el.hasAttribute('data-action-hold') || el.hasAttribute('data-repeat')) {
      if (!warned.has(el)) {
        warned.add(el);
        console.warn('LibreShard: long press and double tap are ignored on a button that holds or repeats', el);
      }
      return null;
    }
    return { long, double };
  }
  // One press of a gesture's action or keys (the action wins). It says which gesture, so the viewer
  // can mark it with a longer pulse or another sound.
  function pressGesture(el, g) {
    const msg = el.hasAttribute(`data-${g}-action`) ? { t: 'press', action: String(el.dataset[g + 'Action']) } : { t: 'press', keys: el.dataset[g + 'Key'] };
    msg[g] = true;
    post(Object.assign(msg, extra(own(el))));
  }

  // A tap: pressed at once, or, on a button with a double tap, after DOUBLE_MS unless a second comes
  const waitingTap = new Map(); // button → timer
  const longDone = new Set(); // buttons whose long press fired: their next click is part of it
  function activate(el) {
    const g = gesturesOf(el);
    if (!g || !g.double) { if (isTap(el)) tap(el); return; }
    if (waitingTap.has(el)) {
      clearTimeout(waitingTap.get(el));
      waitingTap.delete(el);
      pressGesture(el, 'double');
      return;
    }
    waitingTap.set(el, setTimeout(() => { waitingTap.delete(el); if (isTap(el)) tap(el); }, DOUBLE_MS));
  }

  translate();

  document.addEventListener('click', (e) => {
    const el = e.target.closest(BUTTON);
    if (!el) return;
    if (longDone.delete(el)) return;
    // A [data-repeat] button already pressed on pointerdown; a click from the keyboard (detail 0) didn't
    if (el.hasAttribute('data-repeat') && e.detail !== 0) return;
    activate(el);
  });

  // Browsers only fire click for the primary pointer, so a [data-key] tapped with a second finger
  // (while the first one holds a [data-hold], say Alt + Tab) is pressed on its pointerup instead,
  // if the finger lifts over the same button.
  const secondary = new Map(); // pointerId → button
  document.addEventListener('pointerdown', (e) => {
    if (e.isPrimary) return;
    const el = e.target.closest(BUTTON);
    if (el && !el.hasAttribute('data-repeat')) secondary.set(e.pointerId, el);
  });
  document.addEventListener('pointerup', (e) => {
    const el = secondary.get(e.pointerId);
    if (!el) return;
    secondary.delete(e.pointerId);
    if (longDone.delete(el)) return;
    const over = document.elementFromPoint(e.clientX, e.clientY);
    if (over && el.contains(over)) activate(el);
  });
  document.addEventListener('pointercancel', (e) => secondary.delete(e.pointerId));

  // The long press: a timer from pointerdown, dropped if the finger lifts, leaves or moves away first
  const pressing = new Map(); // pointerId → { el, x, y, timer }
  const dropLong = (id) => { const p = pressing.get(id); if (p) { clearTimeout(p.timer); pressing.delete(id); } };
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest(BUTTON);
    if (!el) return;
    longDone.delete(el); // a click lost last time (the finger lifted elsewhere) never swallows this one
    const g = gesturesOf(el);
    if (!g || !g.long) return;
    dropLong(e.pointerId);
    const p = { el, x: e.clientX, y: e.clientY };
    p.timer = setTimeout(() => {
      pressing.delete(e.pointerId);
      longDone.add(el);
      if (waitingTap.has(el)) { clearTimeout(waitingTap.get(el)); waitingTap.delete(el); }
      pressGesture(el, 'long');
    }, LONG_MS);
    pressing.set(e.pointerId, p);
  });
  document.addEventListener('pointermove', (e) => {
    const p = pressing.get(e.pointerId);
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > MOVE_PX) dropLong(e.pointerId);
  });
  document.addEventListener('pointerup', (e) => dropLong(e.pointerId));
  document.addEventListener('pointercancel', (e) => dropLong(e.pointerId));
  // A finger held down also opens the browser's menu (Android): not on a button with a long press
  document.addEventListener('contextmenu', (e) => {
    const el = e.target.closest && e.target.closest(BUTTON);
    const g = el && gesturesOf(el);
    if (g && g.long) e.preventDefault();
  });

  // [data-key][data-repeat] (or [data-action][data-repeat]): presses at once and, while the finger stays on it, again every
  // data-repeat ms (100 by default, 50–1000) after a 400 ms pause. Stops on release, on cancel and
  // when the page is hidden. For keys a held press wouldn't repeat, such as the volume.
  let repeat = null;
  function stopRepeat() {
    if (!repeat) return;
    clearTimeout(repeat.timer);
    clearInterval(repeat.interval);
    repeat = null;
  }
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest(TAP);
    if (!el || !el.hasAttribute('data-repeat')) return;
    stopRepeat();
    try { el.setPointerCapture(e.pointerId); } catch {}
    const every = Math.min(1000, Math.max(50, parseInt(el.dataset.repeat, 10) || 100));
    // Only the first press makes the sound on tap
    const fire = () => tap(el, { repeat: true });
    tap(el);
    repeat = { el, pointer: e.pointerId };
    repeat.timer = setTimeout(() => { if (repeat) repeat.interval = setInterval(fire, every); }, 400);
  });
  const endRepeat = (e) => { if (repeat && e.pointerId === repeat.pointer) stopRepeat(); };
  document.addEventListener('pointerup', endRepeat);
  document.addEventListener('pointercancel', endRepeat);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    stopRepeat();
    for (const id of [...pressing.keys()]) dropLong(id);
  });
  window.addEventListener('blur', stopRepeat);
  // [data-hold] holds keys and [data-action-hold] an action while the finger is on the button
  const HOLD = '[data-hold],[data-action-hold]';
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest(HOLD);
    if (!el) return;
    // Capture the pointer: pointerup reaches this button even if the finger or mouse leaves it
    try { el.setPointerCapture(e.pointerId); } catch {}
    if (el.hasAttribute('data-action-hold')) Shard.actionDown(el.dataset.actionHold, own(el)); else Shard.hold(el.dataset.hold, own(el));
  });
  const up = (e) => {
    const el = e.target.closest(HOLD);
    if (!el) return;
    if (el.hasAttribute('data-action-hold')) Shard.actionUp(el.dataset.actionHold); else Shard.release(el.dataset.hold);
  };
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
})();
