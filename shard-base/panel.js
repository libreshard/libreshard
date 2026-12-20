// SPDX-License-Identifier: MIT-0
// Draws a panel made with LibreShard's editor. The panel comes from layout.js (window.LS_PANEL,
// generated from panel.json); the editor's preview calls LibrePanel.render() with its own copy.
// Buttons get data-action / data-action-hold / data-repeat, so the viewer's shard API runs their
// actions (panel format 2: panel-format.js); only toggles and page buttons are handled here.
// A button with no text or icon shows what its action does: its default in the editor's preview,
// and on the tablet whatever the user chose for it on the PC. Texts always go in with textContent, never as HTML.
// window.Shard is injected after this script and doesn't exist in the editor's preview, so drawing
// never needs it: only tapping a toggle and remembering its state do.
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
  const defaultLabel = (a) => (!a ? '' : typeof a.default === 'string' ? keyLabel(a.default) : a.default ? 'Macro'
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
      const label = make('span', 'lsp-text', look.label);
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
      if (e.target.closest && e.target.closest('[data-action-hold], [data-repeat], .lsp-tabs')) return;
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
    const saved = { toggles: {}, page: null };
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

    function button(b) {
      let look = b.type === 'toggle' && saved.toggles[b.id] && b.alt ? { ...b, ...b.alt } : b;
      // The action this button runs now (a toggle's depends on its state)
      const action = b.action || (b.actions && b.actions[saved.toggles[b.id] ? 1 : 0]);
      if (action) look = { ...look, does: defaultLabel(actions.get(action)) };
      // A page button with nothing to show says where it goes
      if (b.type === 'page' && !look.label && !look.icon) {
        const target = { back: '↩', next: '→', prev: '←' }[b.page] || '→ ' + (pages.find((p) => p.id === b.page)?.name || '');
        look = { ...look, label: target };
      }
      const tag = b.type === 'label' || b.type === 'none' ? 'div' : 'button';
      const el = make(tag, 'ls-btn lsp-btn' + (b.type === 'label' ? ' lsp-label' : b.type === 'none' ? ' lsp-none' : ''));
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
      content(el, look, imageUrl);
      if (!look.label && tag === 'button') {
        const what = action ? actions.get(action)?.label || look.does : b.type === 'page' ? b.page : '';
        if (what) el.setAttribute('aria-label', what);
      }
      if (b.type === 'toggle') {
        el.setAttribute('aria-pressed', String(!!saved.toggles[b.id]));
        el.addEventListener('click', (e) => {
          if (afterSwipe(e)) return;
          const on = !!saved.toggles[b.id];
          if (window.Shard) Shard.action(b.actions[on ? 1 : 0]);
          if (on) delete saved.toggles[b.id]; else saved.toggles[b.id] = 1;
          remember();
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

    function draw() {
      grid.replaceChildren(...pages[current].buttons.map(button));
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

    // The page and toggles this tablet had, once the viewer answers (the redraw is cheap)
    if (window.Shard && opts.restore !== false) {
      Shard.load().then((d) => {
        if (!d || typeof d !== 'object') return;
        if (d.toggles && typeof d.toggles === 'object') {
          for (const p of pages) for (const b of p.buttons) if (b.type === 'toggle' && d.toggles[b.id] === 1) saved.toggles[b.id] = 1;
        }
        const i = pages.findIndex((p) => p.id === d.page);
        if (i >= 0 && opts.page === undefined) { current = i; saved.page = d.page; }
        draw();
      });
    }

    return { showPage: (id) => { const i = pages.findIndex((p) => p.id === id); if (i >= 0) { current = i; draw(); } } };
  }

  window.LibrePanel = { render, swipeStep };

  if (window.LS_PANEL) {
    const start = () => render(window.LS_PANEL, document.getElementById('panel'), { name: window.LS_PANEL_NAME });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  }
})();
