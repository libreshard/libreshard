// SPDX-License-Identifier: MIT-0
// Draws a panel made with LibreShard's editor. The panel comes from layout.js (window.LS_PANEL,
// generated from panel.json); the editor's preview calls LibrePanel.render() with its own copy.
// Buttons get data-action / data-action-hold / data-repeat, so the viewer's shard API runs their
// actions (panel format 2: panel-format.js); only toggles and page buttons are handled here.
// A button with no text or icon shows what its action does: its default in the editor's preview,
// and on the tablet whatever the user chose for it on the PC. Texts always go in with textContent, never as HTML.
// window.Shard is injected after this script and doesn't exist in the editor's preview, so drawing
// never needs it: only tapping a toggle or a widget and remembering their state do.
// Widgets (clock, timer, stopwatch, counter) work here alone: they send nothing to the PC. A tap
// starts, pauses or counts; a long press resets (or, on a counter, subtracts). Their state is saved
// on the tablet with the toggles', so a running stopwatch or timer keeps going across reloads.
// A slider (0.7.2) is an <input type="range" data-action-value>: the shard API sends its value. One
// that sets the master volume follows it, except while the finger is on it. Texts with {volume},
// {cpu}, {ram}, {gpu}, {media.title}, {media.artist} or {app} show that live data from the PC (Shard.onState);
// the editor's preview shows them as written.
// Connectors (0.8): a text may show what a connector publishes ({obs.scene}), and a press or toggle
// button with "state" lights up while that state is true or equals its "is". A toggle that follows a
// state shows the look of the state it's in and runs the action that changes it; while the state is
// unknown (the connector isn't connected) it works on its own, as any toggle.
// Action states (0.8.2): "state": { "action": true } lights a press or toggle button while its action
// (a toggle's first) is on, as the PC tells it (the microphone muted, an output in use), and a slider
// whose action has a value (a program's volume) follows it.
(() => {
  const FONTS = { mono: 'var(--ls-mono)', serif: 'Georgia, Cambria, "Times New Roman", serif' };
  const SCALE = { s: '0.85', l: '1.2' };
  const GAPS = { compact: 'clamp(4px, .8vmin, 8px)', wide: 'clamp(12px, 2.4vmin, 24px)' };

  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };

  // "#1a3150" → [26, 49, 80]
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const darker = (hex, k = 0.72) => '#' + rgb(hex).map((c) => Math.round(c * k).toString(16).padStart(2, '0')).join('');
  // Dark text on light colors, light text on dark ones
  const readableOn = (hex) => {
    const [r, g, b] = rgb(hex).map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#0d1b2a' : '#ffffff';
  };
  // A gradient darkens towards the bottom; light colors only a little, or they turn grey
  const fill = (kind, hex) => (kind === 'none' ? 'transparent' : kind === 'flat' ? hex
    : `linear-gradient(180deg, ${hex}, ${darker(hex, readableOn(hex) === '#ffffff' ? 0.72 : 0.92)})`);

  function keyLabel(combo) {
    return window.LS && LS.keyLabel ? LS.keyLabel(combo) : combo;
  }
  // What an action does by default, for a label: its keys, "Macro", or ↗ and ♪ for an action that
  // opens something or plays a sound (picked on the PC)
  const defaultLabel = (a) => (!a || a.kind === 'value' ? '' : typeof a.default === 'string' ? keyLabel(a.default)
    : a.default?.connector ? a.default.connector + ': ' + (a.default.value ?? a.default.action) : a.default ? 'Macro'
      : a.kind === 'open' ? '↗' : a.kind === 'sound' ? '♪' : '');

  // The panel's look as variables on <html>: its theme's base colors (--ls-*, from themes.js) and
  // its settings (panel.json "style" over the theme's, as --lsp-*); the background goes on <body>.
  // Without themes.js the panel's own settings still apply.
  function applyStyle(doc, style, imageUrl) {
    const root = doc.documentElement.style;
    const set = (name, value) => (value == null ? root.removeProperty(name) : root.setProperty(name, value));
    const theme = window.LS_THEMES ? LS_THEMES.resolve(style) : null;
    for (const [name, value] of Object.entries(theme ? theme.vars : {})) set(name, value);
    root.colorScheme = theme ? theme.scheme : '';
    const s = theme ? theme.style : style || {};
    const b = s.button || {};
    const bg = s.background;
    let background = null;
    if (bg?.kind === 'color') background = bg.color;
    else if (bg?.kind === 'gradient') background = `linear-gradient(160deg, ${bg.colors[0]}, ${bg.colors[1]})`;
    else if (bg?.kind === 'image') {
      const dim = (bg.dim || 0) / 100;
      background = `linear-gradient(rgba(0,0,0,${dim}), rgba(0,0,0,${dim})), url("${imageUrl(bg.file)}") center / cover no-repeat, #000`;
    }
    set('--lsp-bg', background);
    set('--lsp-fill', b.color || b.fill ? fill(b.fill || 'gradient', b.color || '#1a3150') : null);
    set('--lsp-border', b.border != null ? b.border + 'px' : null);
    set('--lsp-border-color', b.borderColor || null);
    // The radius shrinks with smaller screens like --ls-radius: 18 gives the base styles' 1.8vmin
    set('--lsp-radius', b.radius != null ? `min(${b.radius}px, ${b.radius * 0.1}vmin)` : null);
    set('--lsp-shadow', b.shadow ? '0 3px 10px rgba(0, 0, 0, .45)' : null);
    set('--lsp-active', b.activeColor || null);
    set('--lsp-active-text', b.activeColor ? readableOn(b.activeColor) : null);
    set('--lsp-text', s.text?.color || null);
    set('--lsp-scale', SCALE[s.text?.size] || null);
    set('--lsp-font', FONTS[s.text?.font] || null);
    set('--ls-gap', GAPS[s.spacing] || null);
    const tabs = s.tabs || {};
    set('--lsp-tab-radius', tabs.radius != null ? tabs.radius + 'px' : null);
    set('--lsp-tab-bg', tabs.fill ? (tabs.fill === 'none' ? 'transparent' : tabs.color || null) : null);
    set('--lsp-tab-text', tabs.textColor || null);
    set('--lsp-tab-border', tabs.borderColor || null);
    set('--lsp-tab-active-bg', tabs.activeColor || null);
    set('--lsp-tab-active-text', tabs.activeTextColor || null);
    set('--lsp-tab-active-border', tabs.activeBorderColor || null);
    return { bleed: b.imageFit === 'bleed', style: s };
  }

  /* ---------- Live data ---------- */
  const LIVE_TEXT = /\{(volume|cpu|ram|gpu|media\.title|media\.artist|app)\}/g;
  let live = null; // the last live data from the PC ({ volume, media, system, app }), null until it comes
  const liveTexts = new Set(); // [element, text] of the texts on screen that show live data
  const percent = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v)) : null);
  // One token's value in the live data `d`; '—' while unknown (nothing playing, no sound device…)
  function liveValue(token, d) {
    const v = token === 'volume' ? percent(d.volume?.level)
      : token === 'cpu' ? percent(d.system?.cpu)
        : token === 'ram' ? percent(d.system?.ram)
          : token === 'gpu' ? percent(d.system?.gpu)
            : token === 'media.title' ? d.media?.title
              : token === 'media.artist' ? d.media?.artist
                : d.app?.name;
    return typeof v === 'string' && v ? v : '—';
  }
  // What a connector publishes, as text: a number with at most one decimal, a list by its length,
  // true and false as ● and ○; '—' while unknown
  const CONNECTOR_TEXT = /\{(?!media\.)([a-z0-9-]{1,64})\.([a-z0-9_-][a-z0-9_.-]{0,63})\}/g;
  const own = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  const stateOf = (d, id, key) => (own(d?.connectors, id) && own(d.connectors[id], key) ? d.connectors[id][key] : undefined);
  function connectorValue(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return String(Math.round(v * 10) / 10);
    if (typeof v === 'boolean') return v ? '●' : '○';
    if (Array.isArray(v)) return String(v.length);
    return typeof v === 'string' && v ? v : '—';
  }
  const fillLive = (text, d) => text.replace(LIVE_TEXT, (_, token) => liveValue(token, d || {}))
    .replace(CONNECTOR_TEXT, (_, id, key) => connectorValue(stateOf(d, id, key)));
  // Whether a button's "state" holds now: true, false, or null while unknown. `b`: the button, for
  // a state that follows its own action
  function lit(state, d, b) {
    if (state.action) {
      const id = b && (b.action || (b.actions && b.actions[0]));
      const st = id && own(d?.actions, id) ? d.actions[id] : undefined;
      return st && typeof st.on === 'boolean' ? st.on : null;
    }
    const v = stateOf(d, state.connector, state.key);
    if (v === undefined || v === null) return null;
    return state.is === undefined ? v === true : v === state.is;
  }
  // A text with its tokens filled in; as written where there is no shard API (the editor's preview)
  const liveText = (text) => (window.Shard ? fillLive(text, live) : text);
  const showLive = () => { for (const [el, text] of liveTexts) el.textContent = liveText(text); };

  function content(btn, look, imageUrl) {
    const icon = look.icon;
    const parts = [];
    if (icon?.kind === 'image') {
      const img = make('img', 'lsp-img');
      img.alt = '';
      img.src = imageUrl(icon.file);
      btn.classList.add('lsp-has-img');
      btn.append(img);
    } else if (icon?.kind === 'builtin') parts.push(make('span', 'ls-i i-' + icon.name));
    else if (icon?.kind === 'emoji') parts.push(make('span', 'lsp-emoji', icon.text));
    if (look.label) {
      const label = make('span', 'lsp-text', liveText(look.label));
      if (look.label.search(LIVE_TEXT) >= 0 || look.label.search(CONNECTOR_TEXT) >= 0) liveTexts.add([label, look.label]);
      if (look.labelSize && look.labelSize !== 'm') label.classList.add('lsp-' + look.labelSize);
      if (look.labelPos === 'top') parts.unshift(label); else parts.push(label);
    } else if (!icon && look.does !== undefined && (look.does || window.Shard)) {
      // Nothing else to show: what the action does (on the tablet, filled in once the PC says)
      parts.push(make('span', 'ls-key', look.does));
    }
    // Where the text goes: over an image at the bottom unless chosen otherwise; without an image
    // the icon and text stay together, in the middle unless a position was chosen
    const pos = look.labelPos || (icon?.kind === 'image' ? 'bottom' : 'middle');
    if (pos !== 'middle') btn.classList.add('lsp-' + pos);
    btn.append(...parts);
    const fillKind = (panelStyle.button || {}).fill || 'gradient';
    if (look.color) btn.style.setProperty(btn.classList.contains('lsp-label') ? '--lsp-label-fill' : '--lsp-fill', fill(fillKind === 'none' ? 'flat' : fillKind, look.color));
    if (look.textColor) btn.style.setProperty('--lsp-text', look.textColor);
    if (look.bgImage) {
      btn.classList.add('lsp-has-bg');
      btn.style.setProperty('--lsp-bg-image', `url("${imageUrl(look.bgImage)}")`);
      if (look.color) btn.style.setProperty('--lsp-bg-color', look.color);
    }
  }

  let panelStyle = {};
  let onActions = () => {};
  let listening = false;
  let onLive = () => {};
  let watching = false;

  /* ---------- Widgets ---------- */
  const WIDGETS = new Set(['clock', 'timer', 'stopwatch', 'counter']);
  const LONG_MS = 500; // as shard-api.js's long press
  const MOVE_PX = 10;
  const COUNT_MAX = 999999;
  let ticker = null; // the next repaint of the widgets of the panel drawn last

  // 75000 → "1:15"; 3 723 000 → "1:02:03"; with tenths under an hour: "1:15.3"
  function clockTime(ms, tenths) {
    const all = Math.floor(ms / 1000);
    const h = Math.floor(all / 3600);
    const m = Math.floor((all % 3600) / 60);
    const sec = String(all % 60).padStart(2, '0');
    if (h) return `${h}:${String(m).padStart(2, '0')}:${sec}`;
    return `${m}:${sec}` + (tenths ? '.' + Math.floor((ms % 1000) / 100) : '');
  }

  // The time of day in the tablet's language, with the hours the panel chose: [time, "PM" or ""]
  const clockFormats = new Map();
  function timeOfDay(b, date) {
    const key = (b.hours === 12 ? 'h12' : 'h23') + (b.seconds ? 's' : '');
    if (!clockFormats.has(key)) {
      const lang = (window.Shard && Shard.lang) || navigator.language || 'en';
      const opts = { hour: 'numeric', minute: '2-digit', second: b.seconds ? '2-digit' : undefined, hourCycle: b.hours === 12 ? 'h12' : 'h23' };
      let f;
      try { f = new Intl.DateTimeFormat(lang, opts); } catch { f = new Intl.DateTimeFormat('en', opts); }
      clockFormats.set(key, f);
    }
    const parts = clockFormats.get(key).formatToParts(date);
    const time = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim();
    return [time, parts.filter((p) => p.type === 'dayPeriod').map((p) => p.value).join('')];
  }

  // A widget's saved state, as it came from Shard.load(), checked against its button: or undefined
  function cleanWidget(b, w) {
    if (!w || typeof w !== 'object') return undefined;
    const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined);
    if (b.type === 'counter') { const n = num(w.n, -COUNT_MAX, COUNT_MAX); return n === undefined ? undefined : { n: Math.round(n) }; }
    const now = Date.now();
    if (b.type === 'stopwatch') {
      const ms = num(w.ms, 0, 1e12);
      if (ms === undefined) return undefined;
      const since = num(w.since, 0, now);
      return since === undefined ? { ms } : { ms, since };
    }
    if (b.type === 'timer') {
      if (w.done === true) return { left: 0, done: true };
      const full = (b.duration || 300) * 1000;
      const end = num(w.end, 0, now + full);
      if (end !== undefined) return { end };
      const left = num(w.left, 0, full);
      return left === undefined ? undefined : { left };
    }
    return undefined;
  }

  // A finished touch as a page step: 1 next, -1 previous, 0 none. dx and dy in px (where the finger
  // lifted minus where it touched), ms how long it took, width the panel's. Mostly sideways, and
  // either far enough or quick (a flick).
  function swipeStep(dx, dy, ms, width) {
    const ax = Math.abs(dx);
    if (ax < 1.5 * Math.abs(dy)) return 0;
    const far = ax >= Math.max(60, width * 0.15);
    const flick = ax >= 40 && ms <= 300;
    return far || flick ? (dx < 0 ? 1 : -1) : 0;
  }

  // Swiping between pages, with a finger or a pen; never with a mouse, nor in the editor's preview
  // (it has no window.Shard and its own dragging). The listeners go on the document once, and act
  // on the panel drawn last (`swiper`, set by render).
  // Buttons that act on click (press, toggle, page) lose that click when the finger moved enough
  // to swipe: blocked on window in the capture phase, before shard-api.js sees it. Hold and repeat
  // buttons already pressed on touch, so a swipe that starts on one changes nothing. A second
  // finger cancels the swipe, so holding one button and tapping another still works.
  let swiper = null; // { step(n) } while the panel has more than one page
  const swipeDocs = new WeakSet();
  let swallowUntil = 0;
  // The page change removes the button the swipe started on, and a click may still reach it
  // there, outside the document, where the window listener can't stop it: the panel's own toggle
  // and page buttons ask this too.
  const afterSwipe = (e) => e.timeStamp <= swallowUntil;
  function listenForSwipes(doc) {
    if (swipeDocs.has(doc)) return;
    swipeDocs.add(doc);
    const win = doc.defaultView;
    let touch = null; // { id, x, y, t }
    doc.addEventListener('pointerdown', (e) => {
      swallowUntil = 0;
      if (!e.isPrimary) { touch = null; return; }
      touch = null;
      if (!swiper || !win.Shard || e.pointerType === 'mouse') return;
      if (e.target.closest && e.target.closest('[data-action-hold], [data-repeat], [data-action-value], .lsp-tabs')) return;
      touch = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp };
    });
    doc.addEventListener('pointerup', (e) => {
      if (!touch || e.pointerId !== touch.id) return;
      const step = swipeStep(e.clientX - touch.x, e.clientY - touch.y, e.timeStamp - touch.t, win.innerWidth);
      touch = null;
      if (!step || !swiper) return;
      // The click this touch may still fire is not a tap; a new touch clears this
      swallowUntil = e.timeStamp + 500;
      swiper.step(step);
    });
    doc.addEventListener('pointercancel', (e) => { if (touch && e.pointerId === touch.id) touch = null; });
    win.addEventListener('click', (e) => {
      if (e.timeStamp > swallowUntil) return;
      swallowUntil = 0;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }

  // Draws `panel` inside `root` (an empty element). opts: { name, page, images: { "images/…": url } }.
  // Returns { showPage(id) }.
  function render(panel, root, opts = {}) {
    const doc = root.ownerDocument;
    const images = opts.images || {};
    const imageUrl = (file) => images[file] || file;
    const pages = panel.pages;
    const actions = new Map((panel.actions || []).map((a) => [a.id, a]));
    // What each action does on this PC, once the viewer says (null: not known yet)
    let values = null;
    panelStyle = {};
    const saved = { toggles: {}, page: null, widgets: {} };
    const history = [];
    let current = 0;

    root.replaceChildren();
    root.classList.add('ls-app', 'lsp');
    doc.body.classList.add('lsp-body');
    const look = applyStyle(doc, panel.style, imageUrl);
    panelStyle = look.style;
    root.classList.toggle('lsp-bleed', look.bleed);

    const head = make('header', 'ls-head');
    const title = make('h1', 'ls-title', opts.name || '');
    const tabs = make('nav', 'lsp-tabs');
    head.append(title, tabs);
    const body = make('section', 'ls-body');
    const grid = make('div', 'lsp-grid');
    grid.style.gridTemplateColumns = `repeat(${panel.grid.cols}, minmax(0, 1fr))`;
    grid.style.gridTemplateRows = `repeat(${panel.grid.rows}, minmax(0, 1fr))`;
    body.append(grid);
    root.append(head, body);
    if (opts.name) doc.title = opts.name;

    const showTabs = panel.pageBar !== false && pages.length > 1;
    tabs.hidden = !showTabs;
    if (showTabs) {
      for (const [i, p] of pages.entries()) {
        const tab = make('button', 'lsp-tab', p.name);
        tab.type = 'button';
        tab.addEventListener('click', () => go(i, true));
        tabs.append(tab);
      }
    }

    const remember = () => { if (window.Shard) Shard.save(saved); };

    // Widgets: what each one shows now, its taps, and one timer that repaints the ones on screen
    const widgetButtons = pages.flatMap((p) => p.buttons.filter((b) => WIDGETS.has(b.type)));
    const shown = new Map(); // widget element on screen → its button
    const stateOf = (b) => saved.widgets[b.id] || {};
    const timerLeft = (b) => {
      const w = stateOf(b);
      return w.end ? Math.max(0, w.end - Date.now()) : w.left ?? (b.duration || 300) * 1000;
    };
    function paint(el, b) {
      const w = stateOf(b);
      let text = '';
      let small = '';
      if (b.type === 'clock') [text, small] = timeOfDay(b, new Date());
      else if (b.type === 'counter') text = String(w.n || 0);
      else if (b.type === 'stopwatch') text = clockTime((w.ms || 0) + (w.since ? Date.now() - w.since : 0), true);
      else if (b.type === 'timer') text = clockTime(Math.ceil(timerLeft(b) / 1000) * 1000, false);
      const value = el.querySelector('.lsp-value');
      if (value.dataset.text !== text + small) {
        value.dataset.text = text + small;
        value.firstChild.textContent = text;
        value.lastChild.textContent = small;
        // The digits shrink to fit the button: by how many characters there are
        value.style.setProperty('--lsp-chars', String(Math.max(3, [...text].length + (small ? 1.5 : 0))));
      }
      // Paused with some time on it: the time shows dimmed
      const paused = (b.type === 'stopwatch' && !w.since && w.ms > 0) || (b.type === 'timer' && !w.end && !w.done && w.left !== undefined);
      el.classList.toggle('lsp-paused', paused);
      el.classList.toggle('lsp-done', b.type === 'timer' && !!w.done);
    }
    // Repaints the widgets on screen, ends timers that ran out (on any page), and waits until the
    // next change: the next second of a clock, tenth of a running stopwatch or second of a timer
    function tick() {
      clearTimeout(ticker);
      ticker = null;
      const now = Date.now();
      for (const b of widgetButtons) {
        const w = saved.widgets[b.id];
        if (b.type !== 'timer' || !w || !w.end || w.end > now) continue;
        saved.widgets[b.id] = { left: 0, done: true };
        remember();
        if (window.Shard && Shard.vibrate) Shard.vibrate('alarm');
      }
      let wait = Infinity;
      for (const [el, b] of shown) {
        paint(el, b);
        const w = stateOf(b);
        if (b.type === 'clock') wait = Math.min(wait, 1000 - (now % 1000));
        else if (b.type === 'stopwatch' && w.since) wait = Math.min(wait, 100 - ((now - w.since) % 100));
      }
      for (const b of widgetButtons) {
        const w = saved.widgets[b.id];
        if (b.type === 'timer' && w && w.end) wait = Math.min(wait, ((w.end - now) % 1000) || 1000);
      }
      if (wait < Infinity) ticker = setTimeout(tick, Math.max(16, wait + 5));
    }
    function widgetTap(b) {
      const w = stateOf(b);
      const now = Date.now();
      if (b.type === 'counter') saved.widgets[b.id] = { n: Math.min(COUNT_MAX, (w.n || 0) + (b.step || 1)) };
      else if (b.type === 'stopwatch') saved.widgets[b.id] = w.since ? { ms: (w.ms || 0) + now - w.since } : { ms: w.ms || 0, since: now };
      else if (b.type === 'timer') {
        // A tap on a finished timer sets it back to its full time, ready to start again
        if (w.done) delete saved.widgets[b.id];
        else saved.widgets[b.id] = w.end ? { left: Math.max(0, w.end - now) } : { end: now + timerLeft(b) };
      }
    }
    function widgetLong(b) {
      const w = stateOf(b);
      if (b.type === 'counter' && b.onLong !== 'reset') saved.widgets[b.id] = { n: Math.max(-COUNT_MAX, (w.n || 0) - (b.step || 1)) };
      else delete saved.widgets[b.id];
    }
    // A tap or a long press on a widget (the clock has neither). Only on the tablet: in the editor's
    // preview a click selects the button.
    function widgetInput(el, b) {
      if (!window.Shard || b.type === 'clock') return;
      let press = null; // { id, x, y, timer }
      let longDone = false;
      const drop = () => { if (press) { clearTimeout(press.timer); press = null; } };
      const done = () => { remember(); tick(); };
      el.addEventListener('pointerdown', (e) => {
        longDone = false;
        drop();
        if (!e.isPrimary) return;
        press = { id: e.pointerId, x: e.clientX, y: e.clientY };
        press.timer = setTimeout(() => {
          press = null;
          longDone = true;
          if (Shard.vibrate) Shard.vibrate('long');
          widgetLong(b);
          done();
        }, LONG_MS);
      });
      el.addEventListener('pointermove', (e) => {
        if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE_PX) drop();
      });
      for (const type of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(type, drop);
      // A finger held down also opens the browser's menu (Android)
      el.addEventListener('contextmenu', (e) => e.preventDefault());
      el.addEventListener('click', (e) => {
        if (afterSwipe(e)) return;
        if (longDone) { longDone = false; return; }
        if (Shard.vibrate) Shard.vibrate();
        widgetTap(b);
        done();
      });
    }

    // A slider's range: the action's own (0–100 unless it says otherwise). While the finger is on it,
    // and a moment after, the live volume doesn't move it (the PC answers a little later).
    const sliders = new Set(); // [input, action] of the sliders on screen, which may follow a value
    let draggedAt = 0;
    const DRAG_QUIET_MS = 800;
    function slider(el, b, look) {
      const a = actions.get(b.action) || {};
      const input = make('input', 'lsp-range');
      input.type = 'range';
      input.min = String(a.min ?? 0);
      input.max = String(a.max ?? 100);
      input.step = String(a.step ?? 1);
      input.dataset.actionValue = b.action;
      input.setAttribute('aria-label', look.label ? liveText(look.label) : a.label || '');
      const at = slideValue(a);
      input.value = at === null ? String((Number(input.min) + Number(input.max)) / 2) : String(at);
      if (window.Shard) {
        const busy = () => { draggedAt = Infinity; };
        const free = () => { draggedAt = Date.now(); };
        input.addEventListener('pointerdown', busy);
        for (const type of ['pointerup', 'pointercancel', 'change']) input.addEventListener(type, free);
        input.addEventListener('input', () => { if (draggedAt !== Infinity) draggedAt = Date.now(); });
        sliders.add([input, a]);
      } else { input.tabIndex = -1; input.style.pointerEvents = 'none'; } // the editor's preview: a click selects the button
      el.append(input);
    }
    // Where a slider stands now, in its own range (null: not known): its action's own value when the
    // PC sends one (0.8.2, already on that range), else the master volume for one that sets it
    function slideValue(a) {
      const own = a.id && live?.actions?.[a.id];
      if (own && typeof own.value === 'number') return own.value;
      const level = a.default?.builtin === 'volume' ? live?.volume?.level : null;
      if (typeof level !== 'number') return null;
      const min = a.min ?? 0;
      const max = a.max ?? 100;
      return min + (level / 100) * (max - min);
    }
    function followVolume() {
      if (Date.now() - draggedAt < DRAG_QUIET_MS) return;
      for (const [input, a] of sliders) {
        const v = slideValue(a);
        if (v !== null) input.value = String(v);
      }
    }

    // A toggle's state: what it follows, once known, else its own
    const isOn = (b) => {
      const l = b.state && window.Shard ? lit(b.state, live, b) : null;
      return l === null ? !!saved.toggles[b.id] : l;
    };
    function button(b) {
      const on = b.type === 'toggle' && isOn(b);
      let look = on && b.alt ? { ...b, ...b.alt } : b;
      // The action this button runs now (a toggle's depends on its state)
      const action = b.action || (b.actions && b.actions[on ? 1 : 0]);
      if (action && b.type !== 'slider') look = { ...look, does: defaultLabel(actions.get(action)) };
      // A page button with nothing to show says where it goes
      if (b.type === 'page' && !look.label && !look.icon) {
        const target = { back: '↩', next: '→', prev: '←' }[b.page] || '→ ' + (pages.find((p) => p.id === b.page)?.name || '');
        look = { ...look, label: target };
      }
      const widget = WIDGETS.has(b.type);
      const tag = b.type === 'label' || b.type === 'none' || b.type === 'clock' || b.type === 'slider' ? 'div' : 'button';
      const el = make(tag, 'ls-btn lsp-btn' + (b.type === 'label' ? ' lsp-label' : b.type === 'none' ? ' lsp-none' : '') +
        (widget ? ' lsp-widget lsp-' + b.type : '') + (b.type === 'slider' ? ' lsp-slider' + (b.h > b.w ? ' lsp-vertical' : '') : ''));
      el.dataset.id = b.id;
      el.style.gridColumn = `${b.col + 1} / span ${b.w}`;
      el.style.gridRow = `${b.row + 1} / span ${b.h}`;
      if (tag === 'button') el.type = 'button';
      if (b.type === 'press') {
        el.dataset.action = action;
        // Gestures run by shard-api.js (a long press, a double tap)
        if (b.longAction) el.dataset.longAction = b.longAction;
        if (b.doubleAction) el.dataset.doubleAction = b.doubleAction;
      }
      else if (b.type === 'hold') el.dataset.actionHold = action;
      else if (b.type === 'repeat') { el.dataset.action = action; el.dataset.repeat = String(b.repeat); }
      else if (b.type === 'toggle') el.dataset.actionLabel = action;
      else if (b.type === 'none') el.setAttribute('aria-disabled', 'true');
      // Its own sound on tap, read by the shard API (a toggle passes it itself)
      if (b.tapSound && b.type !== 'toggle') el.dataset.tapSound = b.tapSound;
      content(el, look, imageUrl);
      if (b.type === 'slider') slider(el, b, look);
      if (widget) {
        // The time or count, under the label (over it when the label goes at the bottom)
        const value = make('span', 'lsp-value');
        value.append(make('span'), make('span', 'lsp-ampm'));
        const label = el.querySelector('.lsp-text');
        if (label && look.labelPos === 'bottom') label.before(value); else el.append(value);
        shown.set(el, b);
        paint(el, b);
        widgetInput(el, b);
      }
      if (!look.label && tag === 'button' && !widget && b.type !== 'slider') {
        const what = action ? actions.get(action)?.label || look.does : b.type === 'page' ? b.page : '';
        if (what) el.setAttribute('aria-label', what);
      }
      // Following a connector's state: lit while it holds (a toggle by its look, above), and drawn
      // again when it changes
      if (b.state) {
        const now = window.Shard ? lit(b.state, live, b) : null;
        followers.set(el, [b, now]);
        if (b.type === 'press') {
          el.classList.toggle('lsp-lit', now === true);
          el.setAttribute('aria-pressed', String(now === true));
        }
      }
      if (b.type === 'toggle') {
        el.setAttribute('aria-pressed', String(on));
        el.addEventListener('click', (e) => {
          if (afterSwipe(e)) return;
          const now = isOn(b);
          if (window.Shard) Shard.action(b.actions[now ? 1 : 0], b.tapSound ? { tapSound: b.tapSound } : undefined);
          // A toggle that follows a known state changes when the state does
          if (b.state && window.Shard && lit(b.state, live, b) !== null) return;
          if (now) delete saved.toggles[b.id]; else saved.toggles[b.id] = 1;
          remember();
          followers.delete(el);
          el.replaceWith(button(b));
          showActions();
        });
      } else if (b.type === 'page') {
        el.addEventListener('click', (e) => {
          if (afterSwipe(e)) return;
          if (b.page === 'back') { if (history.length) go(history.pop(), false); }
          else if (b.page === 'next') go((current + 1) % pages.length, true);
          else if (b.page === 'prev') go((current - 1 + pages.length) % pages.length, true);
          else go(pages.findIndex((p) => p.id === b.page), true);
        });
      }
      return el;
    }

    // On the tablet the labels show what the user chose on the PC, and unassigned actions are dimmed
    const showActions = () => { if (values && window.LS && LS.showActions) LS.showActions(values, '—'); };

    // Buttons on screen that follow a connector's state: element → [button, lit when drawn]
    const followers = new Map();
    function follow() {
      for (const [el, [b, was]] of [...followers]) {
        if (lit(b.state, live, b) === was || !el.isConnected) continue;
        followers.delete(el);
        el.replaceWith(button(b));
      }
      showActions();
    }

    function draw() {
      shown.clear();
      liveTexts.clear();
      sliders.clear();
      followers.clear();
      grid.replaceChildren(...pages[current].buttons.map(button));
      tick();
      showActions();
      for (const [i, tab] of [...tabs.children].entries()) tab.setAttribute('aria-pressed', String(i === current));
    }

    function go(i, push) {
      if (i < 0 || i >= pages.length || i === current) return false;
      if (push) { history.push(current); if (history.length > 50) history.shift(); }
      current = i;
      saved.page = pages[i].id;
      remember();
      draw();
      return true;
    }

    const start = pages.findIndex((p) => p.id === opts.page);
    current = start >= 0 ? start : 0;
    draw();

    // A swipe goes one page on, without wrapping around at either end; the new page slides in
    // from the side the finger moved away from
    root.classList.toggle('lsp-swipe', pages.length > 1);
    swiper = pages.length > 1 ? {
      step(n) {
        if (!go(current + n, true)) return;
        grid.classList.remove('lsp-in-next', 'lsp-in-prev');
        void grid.offsetWidth; // restarts the animation
        grid.classList.add(n > 0 ? 'lsp-in-next' : 'lsp-in-prev');
      },
    } : null;
    listenForSwipes(doc);

    // Now and whenever the user changes them on the PC (one listener, for the panel drawn last)
    onActions = (v) => { values = v && typeof v === 'object' ? v : {}; showActions(); };
    if (window.Shard && actions.size) {
      if (!listening) { listening = true; Shard.onActions((v) => onActions(v)); }
      Shard.actions().then((v) => onActions(v)).catch(() => {});
    }

    // Live data, when the panel shows any (the manifest asks for it; the user approved it or not)
    const wantsLive = pages.some((p) => p.buttons.some((b) => b.type === 'slider' || b.state ||
      [b.label, b.alt?.label].some((text) => text && (text.search(LIVE_TEXT) >= 0 || text.search(CONNECTOR_TEXT) >= 0))));
    onLive = (d) => { live = d && typeof d === 'object' ? d : {}; showLive(); followVolume(); follow(); };
    if (window.Shard && wantsLive && Shard.onState) {
      if (!watching) { watching = true; Shard.onState((d) => onLive(d)); }
      Shard.state().then((d) => onLive(d)).catch(() => {});
    }

    // The page and toggles this tablet had, once the viewer answers (the redraw is cheap)
    if (window.Shard && opts.restore !== false) {
      Shard.load().then((d) => {
        if (!d || typeof d !== 'object') return;
        if (d.toggles && typeof d.toggles === 'object') {
          for (const p of pages) for (const b of p.buttons) if (b.type === 'toggle' && d.toggles[b.id] === 1) saved.toggles[b.id] = 1;
        }
        if (d.widgets && typeof d.widgets === 'object') {
          for (const b of widgetButtons) {
            const w = cleanWidget(b, d.widgets[b.id]);
            if (w) saved.widgets[b.id] = w;
          }
        }
        const i = pages.findIndex((p) => p.id === d.page);
        if (i >= 0 && opts.page === undefined) { current = i; saved.page = d.page; }
        draw();
      });
    }

    return { showPage: (id) => { const i = pages.findIndex((p) => p.id === id); if (i >= 0) { current = i; draw(); } } };
  }

  window.LibrePanel = { render, swipeStep, clockTime, cleanWidget, fillLive, lit };

  if (window.LS_PANEL) {
    const start = () => render(window.LS_PANEL, document.getElementById('panel'), { name: window.LS_PANEL_NAME });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  }
})();
