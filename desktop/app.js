// LibreShard's desktop window. It talks to the main process only through window.libreshard (preload.js).
// Everything that comes from manifests or devices is rendered as text, never as HTML.
const api = window.libreshard;
let state = null;
let tab = 'connect';
let clockOffset = 0; // main process clock minus ours, for the code countdown

const $ = (id) => document.getElementById(id);
// Something of the shard waits for the user's approval: keys, or actions' default keys
const isPending = (s) => s.pendingKeys.length > 0 || s.pendingActions.length > 0;

function t(key, vars = {}) {
  const s = (state && state.strings[key]) || key;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

// h('div', { class: 'x', onclick: fn }, 'text', child…). Strings become text nodes.
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  return fill(el, ...children);
}

// Replaces an element's content. Unlike replaceChildren(), it skips null/false (optional parts)
// instead of turning them into the text "null".
function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity)
    .filter((c) => c !== null && c !== undefined && c !== false)
    .map((c) => (c instanceof Node ? c : String(c))));
  return el;
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString(state.locale) : '—');
const fmtSize = (bytes) => (bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB');
const iconText = (m) => (m.icon ? [...String(m.icon)].slice(0, 2).join('') : String(m.name || m.id).trim().charAt(0).toUpperCase());

let toastTimer;
function toast(text, error = false) {
  const el = $('toast');
  el.textContent = text;
  el.className = 'toast' + (error ? ' error' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, error ? 8000 : 3500);
}

// Calls the main process; shows its error (if any) instead of failing silently
async function call(fn, ...args) {
  try {
    const r = await fn(...args);
    if (r && r.ok === false) toast((r.errors || [t('error.generic')]).join('\n'), true);
    return r;
  } catch (e) {
    toast(e.message || String(e), true);
    return { ok: false };
  }
}

/* ---------- Header, banners and tabs ---------- */

// Shards that no longer come with LibreShard: one notice with an Install button for each (the
// gallery's usual download and review), until each is installed again or the user says no
let movedBusy = null;
function renderMoved() {
  const list = state.moved;
  $('moved').hidden = !list.length;
  if (!list.length) return;
  const names = list.map((m) => (m.was ? t('moved.renamed', { was: m.was, name: m.name }) : m.name));
  const joined = names.length > 1 ? t('moved.and', { first: names.slice(0, -1).join(', '), last: names[names.length - 1] }) : names[0];
  $('movedText').textContent = t(list.length > 1 ? 'moved.many' : 'moved.one', { names: joined });
  fill($('movedActions'),
    ...list.map((m) => h('button', { class: 'btn small primary', disabled: !!movedBusy, onclick: () => movedInstall(m.id) },
      movedBusy === m.id ? t('gallery.downloading') : t('moved.install', { name: m.name }))),
    h('button', { class: 'btn small', disabled: !!movedBusy, onclick: () => call(api.movedDismiss) }, t('moved.dismiss')));
}
async function movedInstall(id) {
  movedBusy = id;
  renderMoved();
  const r = await call(api.galleryInstall, id);
  movedBusy = null;
  renderMoved();
  if (r && r.ok && r.review) review(r.review, 'install');
}

function renderChrome() {
  const status = $('status');
  status.textContent = state.paused ? t('status.paused') : t('status.active', { count: state.devices.length });
  status.className = 'status' + (state.paused ? ' paused' : '');
  const pause = $('pause');
  pause.textContent = state.paused ? t('action.resume') : t('action.pause');
  pause.className = 'btn' + (state.paused ? ' paused' : '');
  pause.title = t('action.pauseHint');

  const alertOn = state.alertAt && Date.now() + clockOffset - state.alertAt < 5 * 60 * 1000;
  $('alert').hidden = !alertOn;
  $('alert').textContent = t('alert.pairingAttempts');
  $('restart').hidden = !state.restartNeeded;
  $('update').hidden = !state.update.show;
  renderMoved();
  // Never at the same time as the new version notice or the moved shards one
  $('support').hidden = !state.supportAsk || state.update.show || state.moved.length > 0;
  if (state.update.show) $('updateText').textContent = t('update.available', { version: state.update.latest });

  $('devCount').textContent = state.devices.length || '';
  const attention = state.shards.filter(isPending).length + state.rejected.length;
  $('shardWarn').textContent = attention || '';

  for (const b of document.querySelectorAll('.tab')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'tab-' + tab;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
}

/* ---------- Connect ---------- */

function renderConnect() {
  const p = $('tab-connect');
  const card = (q, label) => h('div', { class: 'qr' },
    h('img', { src: q.dataUrl, alt: '' }),
    h('b', null, label),
    h('span', null, q.url));
  const ipQrs = state.pairing.qrs.map((q) => card(q, q.name + (q.vpn ? ' (VPN)' : '')));
  // The fixed name only while this PC answers for it (mdns.js)
  const fixed = state.pairing.fixedQr;
  // The shards on this PC's own screen (a touch monitor), in a window that never takes the focus
  const here = h('button', { class: 'qr here', onclick: () => call(api.openPanel) },
    h('img', { src: 'monitor.svg', alt: '' }),
    h('b', null, t('connect.thisPc')),
    h('span', null, t('connect.thisPcHint')));
  fill(p,
    h('p', null, fixed ? t('connect.introFixed') : t('connect.intro')),
    ipQrs.length ? null : h('p', { class: 'empty' }, t('connect.noNetwork')),
    // The fixed name first: it stays the same when the PC's IP changes. The IPs are for tablets
    // that can't open it (Android 11 and older, among others) or that come over a VPN.
    fixed ? h('div', { class: 'qrs' }, card(fixed, t('connect.fixedTitle')), here) : null,
    fixed && ipQrs.length ? h('h2', null, t('connect.ipTitle')) : null,
    fixed && ipQrs.length ? h('p', { class: 'hint small' }, t('connect.ipHint')) : null,
    ipQrs.length || !fixed ? h('div', { class: 'qrs' }, ipQrs, fixed ? null : here) : null,
    h('h2', null, t('connect.codeTitle')),
    h('div', { class: 'code' }, state.pairing.code),
    h('p', { class: 'hint small', id: 'countdown' }),
    fixed ? h('p', { class: 'hint small' }, t('connect.codeWhere', { url: fixed.url })) : null,
  );
  tick();
}

function tick() {
  const el = $('countdown');
  if (!el || !state) return;
  const left = Math.max(0, Math.round((state.pairing.expiresAt - (Date.now() + clockOffset)) / 1000));
  const mm = Math.floor(left / 60);
  const ss = String(left % 60).padStart(2, '0');
  el.textContent = t('connect.codeHint', { time: `${mm}:${ss}` });
}
setInterval(() => { tick(); if (state) renderChrome(); }, 1000);

/* ---------- Devices ---------- */

function renderDevices() {
  const p = $('tab-devices');
  const rows = state.devices.map((d) => h('div', { class: 'item' },
    h('div', { class: 'item-head' },
      h('div', { class: 'grow' },
        h('input', {
          class: 'device-name', value: d.name, maxlength: '60', 'aria-label': t('devices.name'),
          onchange: (e) => call(api.renameDevice, d.id, e.target.value),
          onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        }),
        h('div', { class: 'meta' },
          d.local ? h('span', { class: 'badge local' }, t('devices.localBadge')) : null,
          t('devices.meta', { created: fmtDate(d.createdAt), seen: fmtDate(d.lastSeen), ip: d.lastIp || '—' }))),
      h('button', { class: 'btn danger small', onclick: () => call(api.removeDevice, d.id) }, t('devices.remove')))));
  fill(p,
    h('p', null, t('devices.intro')),
    rows.length ? h('div', { class: 'list' }, rows) : h('p', { class: 'empty' }, t('devices.none')),
    h('h2', null, t('devices.security')),
    toggle('confirmDevices', t('settings.confirmDevices'), t('settings.confirmDevicesHint')),
  );
}

/* ---------- Shards ---------- */

function renderShards() {
  const p = $('tab-shards');
  if (gal) { renderGallery(p); return; }
  const pending = state.shards.filter(isPending);
  const updatable = state.shards.filter((s) => s.gallery && s.gallery.update);
  const cards = state.shards.map(shardCard);
  const rejected = state.rejected.map((r) => h('div', { class: 'item attention' },
    h('div', { class: 'name' }, r.folder),
    h('ul', { class: 'error-list' }, r.errors.map((e) => h('li', null, e))),
    h('div', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => api.openPath('shard', r.root) }, t('shards.openFolder')))));

  const tile = (cls, icon, title, sub, onclick) => h('button', { class: 'tile ' + cls, onclick },
    h('span', { class: 'tile-ico' }, svgIcon(icon)),
    h('span', { class: 'tile-text' }, h('span', { class: 'tile-title' }, title), h('span', { class: 'tile-sub' }, sub)));
  const iconBtn = (icon, label, onclick, small) => h('button', { class: 'btn with-ico' + (small ? ' small' : ''), onclick }, svgIcon(icon), label);
  fill(p,
    h('div', { class: 'shards-start' },
      tile('gallery', 'gallery', t('shards.explore'), t('shards.galleryHint'), () => openGallery(false)),
      tile('create', 'plus', t('shards.newPanel'), t('shards.newHint'), () => call(api.openEditor))),
    h('p', { class: 'hint small' }, t('shards.aiHint'), ' ',
      h('button', { class: 'btn small with-ico', onclick: () => call(api.openLink, 'aiGuide') }, svgIcon('spark'), t('shards.aiGuide'))),
    h('div', { class: 'group' },
      h('div', { class: 'group-label' }, t('shards.installGroup')),
      h('div', { class: 'row' },
        iconBtn('file', t('shards.installZip'), () => install('zip')),
        iconBtn('link', t('shards.installUrl'), installFromUrl),
        iconBtn('folder', t('shards.installFolder'), () => install('folder')),
        iconBtn('import', t('shards.importStreamDeck'), () => call(api.importStreamDeck))),
      h('p', { class: 'hint small' }, t('shards.dropHint'))),
    h('div', { class: 'group' },
      h('div', { class: 'group-label' }, t('shards.authorsGroup')),
      h('div', { class: 'row' },
        iconBtn('code', t('shards.loadDev'), () => install('dev'), true),
        iconBtn('folderOpen', t('shards.openShardsFolder'), () => api.openPath('shards'), true))),
    pending.length ? h('div', { class: 'warnbox warn' }, t('shards.pendingIntro', { count: pending.length })) : null,
    updatable.length ? h('div', { class: 'warnbox info' }, t('shards.updatesIntro', { count: updatable.length })) : null,
    h('h2', null, t('shards.installed')),
    h('p', { class: 'hint small' }, t('shards.orderHint')),
    h('div', { class: 'list' }, cards),
    rejected.length ? h('h2', null, t('shards.rejected')) : null,
    rejected.length ? h('div', { class: 'list' }, rejected) : null,
  );
}

function shardCard(s) {
  const origin = s.bundled ? t('shards.bundled') : s.linked ? t('shards.linked') : s.panel ? t('shards.panelBadge') : t('shards.userInstalled');
  const risky = s.risk.warning ? h('span', { class: 'badge danger' }, t('risk.badgeWarning'))
    : s.risk.dangerous.length ? h('span', { class: 'badge warn' }, t('risk.badgeSystem')) : null;
  // Actions with no key that the user didn't leave like that on purpose
  const unassigned = s.actions.filter((a) => !a.binding && !a.custom).length;
  return h('div', { class: 'item' + (isPending(s) ? ' attention' : '') + (s.enabled ? '' : ' off') },
    h('div', { class: 'item-head' },
      h('div', { class: 'ico' }, iconText(s)),
      h('div', { class: 'grow' },
        h('div', null,
          h('span', { class: 'name' }, s.name || s.id),
          h('span', { class: 'badge' }, origin),
          s.enabled ? null : h('span', { class: 'badge off' }, t('shards.disabled')),
          isPending(s) ? h('span', { class: 'badge warn' }, t('shards.pendingBadge')) : null,
          unassigned ? h('span', { class: 'badge' }, t('shards.unassignedBadge', { count: unassigned })) : null,
          s.gallery && s.gallery.update ? h('span', { class: 'badge warn' }, t('gallery.updateBadge', { version: s.gallery.update })) : null,
          s.gallery && s.gallery.gone ? h('span', { class: 'badge off' }, t('shards.galleryGone')) : null,
          risky),
        h('div', { class: 'meta' }, [
          s.version ? 'v' + s.version : null,
          s.author ? t('shards.by', { author: s.author }) : null,
          s.keys.length || !s.actions.length ? t('shards.keyCount', { count: s.keys.length }) : null,
          s.actions.length ? t('shards.actionCount', { count: s.actions.length }) : null,
          s.apps.length ? t('shards.onlyIn', { apps: s.apps.join(', ') }) : t('shards.anyApp'),
          s.tags && s.tags.length ? s.tags.map((x) => t('gallery.tag.' + x)).join(', ') : null,
          s.license ? t('shards.license', { license: s.license }) : null,
          s.source && s.source.kind === 'url' ? t('shards.from', { host: s.source.host }) : null,
          s.source && s.source.kind === 'gallery' ? t('shards.fromGallery') : null,
          s.copyOf ? t('shards.copyOf', { name: s.copyOf.name || s.copyOf.id, version: s.copyOf.version || '?' }) : null,
        ].filter(Boolean).join(' · '))),
      h('div', { class: 'order' },
        h('button', { class: 'icon-btn star' + (s.favorite ? ' on' : ''), title: s.favorite ? t('shards.unfavorite') : t('shards.favorite'),
          'aria-label': s.favorite ? t('shards.unfavorite') : t('shards.favorite'), 'aria-pressed': String(s.favorite),
          onclick: () => call(api.setShardFavorite, s.id, !s.favorite) }, s.favorite ? '★' : '☆'),
        h('button', { class: 'icon-btn', title: t('shards.moveUp'), 'aria-label': t('shards.moveUp'), onclick: () => call(api.moveShard, s.id, -1) }, '↑'),
        h('button', { class: 'icon-btn', title: t('shards.moveDown'), 'aria-label': t('shards.moveDown'), onclick: () => call(api.moveShard, s.id, 1) }, '↓'))),
    s.description ? h('div', { class: 'desc' }, s.description) : null,
    h('div', { class: 'actions' },
      isPending(s) ? h('button', { class: 'btn primary small', onclick: () => review(approvalView(s), 'approve') }, t('shards.review')) : null,
      galleryUpdateButton(s),
      // Someone else's panel opens in the editor as a copy: the button says so before it's clicked
      s.panel ? h('button', { class: 'btn small', title: s.ownPanel ? null : t('shards.editCopyHint'), onclick: () => call(api.openEditor, s.id) },
        s.ownPanel ? t('shards.edit') : t('shards.editCopy')) : null,
      h('button', { class: 'btn small', onclick: () => review(approvalView(s), 'view') }, t('shards.permissions')),
      s.actions.length ? h('button', { class: 'btn small', onclick: () => actionsEditor(s) }, t('shards.actions')) : null,
      h('button', { class: 'btn small', onclick: () => appsEditor(s) }, t('shards.apps')),
      s.settingsSchema.length ? h('button', { class: 'btn small', onclick: () => settingsEditor(s) }, t('shards.settings')) : null,
      h('button', { class: 'btn small', onclick: () => call(api.setShardEnabled, s.id, !s.enabled) }, s.enabled ? t('shards.disable') : t('shards.enable')),
      s.url ? h('button', { class: 'btn small', title: s.url, onclick: () => call(api.openShardPage, { shard: s.id }) }, t('shards.page')) : null,
      h('button', { class: 'btn small', onclick: () => api.openShardFolder(s.id) }, t('shards.openFolder')),
      s.bundled || s.linked ? null : h('button', { class: 'btn small', onclick: () => exportShard(s) }, t('shards.export')),
      s.bundled ? null : h('button', { class: 'btn danger small', onclick: () => call(api.uninstallShard, s.id) }, t('shards.uninstall'))));
}

const approvalView = (s) => ({
  manifest: { id: s.id, name: s.name, author: s.author, version: s.version, icon: s.icon, description: s.description, apps: s.apps, keys: s.keys, license: s.license, url: s.url },
  // What each action presses now: the user's key, or its default (which approving approves)
  actions: s.actions.map((a) => ({ id: a.id, label: a.label, group: a.group, kind: a.kind, default: a.binding })),
  risk: s.risk,
  newKeys: s.pendingKeys,
  newActions: s.pendingActions,
  linked: s.linked,
});

// "Version x available" on a card: update from the gallery (the usual review of changes), or go to
// the author's shop for a paid shard
function galleryUpdateButton(s) {
  const g = s.gallery;
  if (!g || !g.update || g.needsApp) return null;
  if (g.paid) return h('button', { class: 'btn primary small', onclick: () => call(api.galleryOpen, s.id, 'buy') }, t('gallery.toShop'));
  return h('button', {
    class: 'btn primary small',
    onclick: async (ev) => {
      ev.target.disabled = true;
      ev.target.textContent = t('gallery.downloading');
      const r = await call(api.galleryInstall, s.id);
      if (r && r.ok && r.review) review(r.review, 'install');
      else renderShards();
    },
  }, t('gallery.update'));
}

async function exportShard(s) {
  const r = await call(api.exportShard, s.id);
  if (r && r.ok && r.saved) toast(t('export.saved', { name: s.name || s.id }));
}

/* ---------- Icons ---------- */

// Small line icons for buttons (24×24, drawn with the text color)
const ICONS = {
  gallery: '<rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><path d="M17.25 13.5l1.1 2.4 2.4 1.1-2.4 1.1-1.1 2.4-1.1-2.4-2.4-1.1 2.4-1.1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 11v6M9 14l3 3 3-3"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderOpen: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v1"/><path d="M3 19l2.5-7.5A2 2 0 0 1 7.4 10H21l-2.6 7.7a2 2 0 0 1-1.9 1.3H5a2 2 0 0 1-2-2z"/>',
  import: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 8h2M14 8h2M8 12h2M14 12h2M12 18v3M9 21h6"/>',
  code: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>',
};
function svgIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ico-svg');
  svg.innerHTML = ICONS[name]; // our own constant markup, never data
  return svg;
}

/* ---------- Gallery ---------- */

// The shards reviewed for LibreShard's gallery, listed in the Shards tab. Its list comes from
// libreshard.com when it opens (the main process keeps it 10 minutes); installing downloads the
// reviewed file and shows the usual review.
let gal = null; // { q, tag, loading, error, entries, busy } while the gallery is open
const GAL_TAGS = ['games', 'streaming', 'creative', 'video', 'audio', 'office', 'development', 'desktop', 'accessibility', 'other'];

async function openGallery(refresh) {
  gal = gal || { q: '', tag: '', entries: null, busy: null };
  gal.loading = true;
  gal.error = null;
  if (tab === 'shards') renderShards();
  const r = await api.galleryList({ refresh });
  if (!gal) return;
  gal.loading = false;
  if (r && r.ok) gal.entries = r.entries;
  else gal.error = ((r && r.errors) || [t('error.generic')]).join(' ');
  if (tab === 'shards') renderShards();
}

async function galleryInstall(e) {
  gal.busy = e.id;
  renderShards();
  const r = await call(api.galleryInstall, e.id);
  if (gal) gal.busy = null;
  if (tab === 'shards') renderShards();
  if (r && r.ok && r.review) review(r.review, 'install');
}

function galleryCard(e) {
  const busy = gal.busy === e.id;
  const taken = e.installed && !e.installed.same;
  const status = e.paid ? h('span', { class: 'badge' }, t('gallery.paid', { price: e.price })) : h('span', { class: 'badge' }, t('gallery.free'));
  const risky = e.risk.warning ? h('span', { class: 'badge danger' }, t('risk.badgeWarning'))
    : e.risk.dangerous.length ? h('span', { class: 'badge warn' }, t('risk.badgeSystem')) : null;
  let action = null;
  if (e.paid) action = h('button', { class: 'btn small primary', onclick: () => call(api.galleryOpen, e.id, 'buy') }, t('gallery.buy'));
  else if (e.needsApp || taken) action = null;
  else if (e.update) action = h('button', { class: 'btn small primary', disabled: busy, onclick: () => galleryInstall(e) }, busy ? t('gallery.downloading') : t('gallery.update'));
  else if (!e.installed) action = h('button', { class: 'btn small primary', disabled: busy, onclick: () => galleryInstall(e) }, busy ? t('gallery.downloading') : t('gallery.install'));
  return h('div', { class: 'item' },
    h('div', { class: 'item-head' },
      h('div', { class: 'ico' }, iconText(e)),
      h('div', { class: 'grow' },
        h('div', null,
          h('span', { class: 'name' }, e.name),
          status,
          e.update ? h('span', { class: 'badge warn' }, t('gallery.updateBadge', { version: e.version }))
            : e.installed && e.installed.same ? h('span', { class: 'badge' }, t('gallery.installed')) : null,
          e.needsApp ? h('span', { class: 'badge off' }, t('gallery.needsAppBadge', { version: e.minAppVersion })) : null,
          risky),
        h('div', { class: 'meta' }, [
          'v' + e.version,
          t('shards.by', { author: e.author }),
          t('shards.keyCount', { count: e.keys.length }),
          e.apps.length ? t('shards.onlyIn', { apps: e.apps.join(', ') }) : t('shards.anyApp'),
          t('shards.license', { license: e.license }),
        ].join(' · ')))),
    h('div', { class: 'desc' }, e.description),
    taken ? h('div', { class: 'hint small' }, t('gallery.idTaken')) : null,
    h('div', { class: 'actions' },
      action,
      h('button', { class: 'btn small', onclick: () => review({ manifest: { ...e, url: undefined }, risk: e.risk }, 'view') }, t('shards.permissions')),
      e.url ? h('button', { class: 'btn small', title: e.url, onclick: () => call(api.galleryOpen, e.id, 'page') }, t('gallery.page')) : null));
}

function renderGallery(p) {
  const q = gal.q.trim().toLowerCase();
  const list = (gal.entries || []).filter((e) => (!gal.tag || e.tags.includes(gal.tag)) &&
    (!q || [e.name, e.author, e.description, ...e.apps, ...e.tags.map((x) => t('gallery.tag.' + x))].join(' ').toLowerCase().includes(q)));
  const search = h('input', { type: 'search', class: 'grow-input', placeholder: t('gallery.search'), value: gal.q,
    oninput: (ev) => { gal.q = ev.target.value; renderShards(); const s = $('galSearch'); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } } });
  search.id = 'galSearch';
  fill(p,
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: () => { gal = null; renderShards(); } }, t('gallery.back')),
      h('h2', { class: 'grow gal-title with-ico' }, svgIcon('gallery'), t('gallery.title')),
      h('button', { class: 'btn small', disabled: gal.loading, onclick: () => openGallery(true) }, t('gallery.refresh'))),
    h('p', { class: 'hint small' }, t('gallery.intro'), ' ',
      h('button', { class: 'btn small', onclick: () => call(api.openLink, 'galleryPublish') }, t('gallery.publish'))),
    h('div', { class: 'row' },
      search,
      h('select', { onchange: (ev) => { gal.tag = ev.target.value; renderShards(); } },
        h('option', { value: '', selected: !gal.tag }, t('gallery.allTags')),
        GAL_TAGS.map((x) => h('option', { value: x, selected: gal.tag === x }, t('gallery.tag.' + x))))),
    gal.loading && !gal.entries ? h('p', { class: 'hint' }, t('gallery.loading')) : null,
    gal.error ? h('div', { class: 'warnbox warn' }, gal.error, ' ', h('button', { class: 'btn small', onclick: () => openGallery(true) }, t('gallery.retry'))) : null,
    gal.entries && !list.length ? h('p', { class: 'hint' }, t('gallery.empty')) : null,
    h('div', { class: 'list' }, list.map(galleryCard)));
}

// "Install from URL…": an address, then the download and the usual review
function installFromUrl() {
  const input = h('input', { type: 'url', class: 'url-input', placeholder: 'https://…', spellcheck: 'false', autocomplete: 'off' });
  const go = h('button', { class: 'btn primary', type: 'submit' }, t('url.download'));
  const cancel = h('button', { class: 'btn', type: 'button', onclick: closeModal }, t('action.cancel'));
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!input.value.trim()) { input.focus(); return; }
      go.disabled = true;
      input.disabled = true;
      go.textContent = t('url.downloading');
      const r = await call(api.installFromUrl, input.value.trim());
      go.disabled = false;
      input.disabled = false;
      go.textContent = t('url.download');
      if (r && r.ok && r.review) review(r.review, 'install');
    },
  },
  h('div', { class: 'label' }, t('url.title')),
  h('p', { class: 'hint small' }, t('url.hint')),
  input,
  h('div', { class: 'buttons' }, cancel, go));
  fill($('dialog'), form);
  $('modal').hidden = false;
  $('modal').onclick = (e) => { if (e.target === $('modal') && !go.disabled) closeModal(); };
  input.focus();
}

async function install(kind) {
  const r = await call(kind === 'dev' ? api.pickDevInstall : api.pickInstall, kind);
  if (r && r.ok && r.review) review(r.review, 'install');
}

/* ---------- Review dialog (install, approve, or just look) ---------- */

function closeModal() { $('modal').hidden = true; }

function review(data, mode) {
  const m = data.manifest;
  const isNew = (k) => (data.newKeys || data.update?.addedKeys || []).includes(k);
  const keyChip = (k, danger) => h('span', { class: 'key' + (danger ? ' danger' : '') + (isNew(k) && mode !== 'view' ? ' new' : '') }, k);
  const actions = data.actions || [];
  const newActions = data.newActions || data.update?.changedActions || [];
  // One line per action: its name, then what it does here (keys, a macro and its steps, or "unassigned")
  const actionRow = (a) => h('div', { class: 'action-review' + (newActions.includes(a.id) && mode !== 'view' ? ' new' : '') },
    h('span', null, a.group ? a.group + ' · ' + a.label : a.label),
    a.default
      ? h('span', { class: 'key' + (riskyIn(a.default, data.risk) ? ' danger' : '') }, bindingLabel(a.default))
      : h('span', { class: 'hint small' }, t({ open: 'review.opensChoice', sound: 'review.soundChoice' }[a.kind] || 'review.noActionKey')),
    a.default && a.default.macro ? h('div', { class: 'macro-sum' }, M.summary(a.default.macro, t, keyLabel)) : null);
  const warnings = [];
  if (data.risk.warning) warnings.push(h('div', { class: 'warnbox danger' }, t('risk.warning')));
  else {
    if (data.risk.dangerous.length) warnings.push(h('div', { class: 'warnbox warn' }, t('risk.system')));
    if (data.risk.canType) warnings.push(h('div', { class: 'warnbox warn' }, t('risk.canType')));
  }
  if (!m.apps || !m.apps.length) warnings.push(h('div', { class: 'hint small' }, t('risk.noApps')));

  const cancel = () => { if (mode === 'install') api.cancelInstall(data.id); closeModal(); };
  const confirm = async () => {
    const r = mode === 'install' ? await call(api.confirmInstall, data.id) : await call(api.approveShard, m.id);
    if (r && r.ok) {
      closeModal();
      toast(mode === 'install' ? t('shards.installed.toast', { name: m.name || m.id }) : t('shards.approved.toast', { name: m.name || m.id }));
      tab = 'shards';
      if (gal) openGallery(false); // its "installed" marks change
    }
  };

  const installTitle = data.link ? t('review.linkTitle') : data.update ? t('review.updateTitle') : t('review.installTitle');
  const title = { install: installTitle, approve: t('review.approveTitle'), view: t('review.viewTitle') }[mode];
  fill($('dialog'),
    h('div', { class: 'label' }, title),
    h('div', { class: 'item-head' },
      h('div', { class: 'ico' }, iconText(m)),
      h('div', { class: 'grow' },
        h('h3', null, m.name || m.id),
        h('div', { class: 'meta' }, [m.version ? 'v' + m.version : null, m.author ? t('shards.by', { author: m.author }) : null, m.id].filter(Boolean).join(' · ')))),
    m.description ? h('div', { class: 'desc' }, m.description) : null,
    data.link ? h('div', { class: 'hint small' }, t('review.linkNote')) : null,
    data.source && data.source.kind === 'url' ? h('div', { class: 'hint small' }, t('review.source', { host: data.source.host })) : null,
    data.source && data.source.kind === 'gallery' ? h('div', { class: 'hint small' }, t('review.fromGallery')) : null,
    data.update ? h('div', { class: 'warnbox warn' },
      t('review.updateFrom', { from: data.update.fromVersion || '?', to: m.version || '?' }),
      data.update.addedKeys.length ? h('div', null, t('review.addedKeys', { keys: data.update.addedKeys.join(', ') })) : null,
      data.update.removedKeys.length ? h('div', null, t('review.removedKeys', { keys: data.update.removedKeys.join(', ') })) : null,
      data.update.changedActions && data.update.changedActions.length ? h('div', null, t('review.changedActions', { count: data.update.changedActions.length })) : null) : null,
    mode === 'approve' && data.newKeys.length ? h('div', { class: 'warnbox warn' }, t('review.pendingKeys', { count: data.newKeys.length })) : null,
    mode === 'approve' && data.newActions && data.newActions.length ? h('div', { class: 'warnbox warn' }, t('review.pendingActions', { count: data.newActions.length })) : null,
    ...warnings,
    actions.length ? h('div', { class: 'section' },
      h('div', { class: 'label' }, t('review.actions', { count: actions.length })),
      h('div', { class: 'hint small' }, t('review.actionsHint')),
      h('div', { class: 'action-review-list' }, actions.map(actionRow))) : null,
    m.keys.length || !actions.length ? h('div', { class: 'section' },
      h('div', { class: 'label' }, t('review.keys', { count: m.keys.length })),
      m.keys.length ? h('div', { class: 'keys' },
        data.risk.dangerous.filter((k) => m.keys.includes(k)).map((k) => keyChip(k, true)),
        data.risk.normal.filter((k) => m.keys.includes(k)).map((k) => keyChip(k, false))) : h('div', { class: 'hint small' }, t('review.noKeys'))) : null,
    h('div', { class: 'section' },
      h('div', { class: 'label' }, t('review.apps')),
      h('div', null, m.apps && m.apps.length ? m.apps.join(', ') : t('shards.anyApp'))),
    h('div', { class: 'section' },
      h('div', { class: 'label' }, t('review.license')),
      h('div', null, m.license || t('shards.noLicense'), ' ',
        m.url ? h('button', { class: 'btn small', title: m.url, onclick: () => call(api.openShardPage, mode === 'install' ? { candidate: data.id } : { shard: m.id }) }, t('shards.page')) : null)),
    data.size ? h('div', { class: 'hint small' }, t('review.size', { files: data.size.files, size: fmtSize(data.size.bytes) })) : null,
    h('div', { class: 'buttons' },
      mode === 'view'
        ? h('button', { class: 'btn primary', onclick: closeModal }, t('action.close'))
        : [h('button', { class: 'btn', onclick: cancel }, t('action.cancel')),
          h('button', { class: 'btn primary', onclick: confirm }, mode === 'install' ? (data.link ? t('review.link') : data.update ? t('review.update') : t('review.install')) : t('review.approve'))]),
  );
  $('modal').hidden = false;
  $('modal').onclick = (e) => { if (e.target === $('modal')) cancel(); };
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('modal').hidden) $('modal').click();
});

/* ---------- Shard settings (declared in its manifest) ---------- */

function settingsEditor(shard) {
  const values = { ...shard.settings };
  const field = (item) => {
    const id = 'shard-set-' + item.id;
    const set = (v) => { values[item.id] = v; };
    if (item.type === 'toggle') {
      return h('div', { class: 'setting' },
        h('div', { class: 'grow' }, h('label', { for: id }, item.label)),
        h('label', { class: 'switch' }, h('input', { type: 'checkbox', id, checked: !!values[item.id], onchange: (e) => set(e.target.checked) }), h('span')));
    }
    let input;
    if (item.type === 'select') {
      input = h('select', { id, onchange: (e) => set(e.target.value) },
        item.options.map((o) => h('option', { value: o.value, selected: values[item.id] === o.value }, o.label)));
    } else if (item.type === 'number') {
      input = h('input', { id, type: 'number', class: 'port', value: String(values[item.id]), min: item.min, max: item.max, step: item.step,
        onchange: (e) => set(Number(e.target.value)) });
    } else if (item.type === 'color') {
      input = h('input', { id, type: 'color', value: values[item.id], onchange: (e) => set(e.target.value) });
    } else {
      input = h('input', { id, type: 'text', class: 'grow-input', value: values[item.id], maxlength: String(item.maxLength), oninput: (e) => set(e.target.value) });
    }
    return h('div', { class: 'setting' }, h('div', { class: 'grow' }, h('label', { for: id }, item.label)), input);
  };
  const save = async () => {
    const r = await call(api.setShardSettings, shard.id, values);
    if (r && r.ok) { closeModal(); toast(t('shardSettings.saved', { name: shard.name || shard.id })); }
  };
  const reset = async () => {
    const r = await call(api.resetShardSettings, shard.id);
    if (r && r.ok) { closeModal(); toast(t('shardSettings.restored', { name: shard.name || shard.id })); }
  };
  fill($('dialog'),
    h('div', { class: 'label' }, t('shardSettings.title')),
    h('h3', null, shard.name || shard.id),
    h('div', null, shard.settingsSchema.map(field)),
    h('div', { class: 'hint small' }, t('shardSettings.hint')),
    h('div', { class: 'buttons' },
      h('button', { class: 'btn', onclick: reset }, t('shardSettings.restore')),
      h('button', { class: 'btn', onclick: closeModal }, t('action.cancel')),
      h('button', { class: 'btn primary', onclick: save }, t('action.save'))));
  $('modal').hidden = false;
  $('modal').onclick = (e) => { if (e.target === $('modal')) closeModal(); };
}

/* ---------- Actions: the keys each of a shard's named actions presses ---------- */

const K = window.Keycodes;
const M = window.Macro;
const keyLabel = (combo) => K.label(combo, state.platform);
// A binding ({ keys } or { macro }) as a chip shows it, the combos it presses, and whether one of
// them is a system shortcut
const soundOf = (id) => (state.sounds?.list || []).find((x) => x.id === id) || null;
const bindingLabel = (b) => (!b ? '' : b.keys !== undefined ? keyLabel(b.keys) : b.open ? t('open.chip', { name: b.open.name })
  : b.sound ? (soundOf(b.sound) ? t('sound.chip', { name: soundOf(b.sound).name }) : t('sound.missing')) : t('macro.chip', { count: b.macro.length }));
// What an action of kind "open" or "sound" says while nothing is picked
const pickKind = (a) => (a.kind === 'open' || a.kind === 'sound' ? a.kind : null);
// One decimal for seconds, in the page's language
const fmtSeconds = (s) => t('sound.seconds', { n: (Math.round(s * 10) / 10).toLocaleString(state.locale) });
const bindingCombos = (b) => (!b ? [] : b.keys !== undefined ? [b.keys] : b.macro ? b.macro.filter((st) => st.keys).map((st) => st.keys) : []);
const riskyIn = (b, risk) => bindingCombos(b).some((k) => risk.dangerous.includes(k));
// Text for searching: lowercase, without accents
const fold = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// While the window is open: { id, query, filter, open (groups the user opened), capture, chooser, macro, taken }
// macro: the macro being edited, { action, steps, chooser (a step's index) }; nothing is saved until "Save macro"
// opener: the "Open" picker, { action, tab, apps (null while loading), url, name }
// soundPick: the action whose "Sound" picker is open
let actionsView = null;

function actionsEditor(shard) {
  actionsView = { id: shard.id, query: '', filter: 'all', open: new Set(), closed: new Set(), capture: null, chooser: null, macro: null, opener: null, soundPick: null, taken: {} };
  drawActions();
  checkTaken();
  $('modal').hidden = false;
  $('modal').onclick = (e) => { if (e.target === $('modal')) closeActions(); };
}

function closeActions() {
  actionsView = null;
  closeModal();
}

// Windows: which of the shard's keys another program already took (only ever a warning)
async function checkTaken() {
  const v = actionsView;
  const shard = v && state.shards.find((x) => x.id === v.id);
  if (!shard || state.platform !== 'win32') return;
  const combos = [...new Set(shard.actions.map((a) => a.binding && a.binding.keys).filter(Boolean))];
  if (!combos.length) return;
  const r = await call(api.actionsTaken, combos);
  if (r && r.ok && actionsView === v) { v.taken = { ...v.taken, ...r.taken }; drawActions(); }
}

async function setActionKey(actionId, binding) {
  const v = actionsView;
  const r = await call(api.setShardAction, v.id, actionId, binding);
  if (r && r.ok && binding && binding.keys && state.platform === 'win32') {
    const t2 = await call(api.actionsTaken, [binding.keys]);
    if (t2 && t2.ok && actionsView === v) v.taken = { ...v.taken, ...t2.taken };
  }
  if (actionsView === v) drawActions();
}

function drawActions() {
  const v = actionsView;
  const shard = state.shards.find((x) => x.id === v.id);
  if (!shard) { closeActions(); return; }
  const many = shard.actions.length > 20;
  const conflictOf = (a) => a.binding && shard.conflicts.find((c) => c.keys === a.binding.keys);
  const labelOf = (id) => (shard.actions.find((x) => x.id === id) || { label: id }).label;
  const q = fold(v.query.trim());
  const shown = shard.actions.filter((a) => {
    if (v.filter === 'unassigned' && a.binding) return false;
    if (v.filter === 'custom' && !a.custom) return false;
    if (!q) return true;
    return [a.label, a.group, bindingLabel(a.binding)].some((x) => fold(x).includes(q));
  });

  function row(a) {
    const keys = a.binding && a.binding.keys;
    const capturing = v.capture && v.capture.action === a.id && v.capture.step === undefined;
    const choosing = v.chooser === a.id;
    const editing = v.macro && v.macro.action === a.id;
    const opening = v.opener && v.opener.action === a.id;
    const picking = v.soundPick === a.id;
    const lostSound = !!(a.binding && a.binding.sound && !soundOf(a.binding.sound));
    const conflict = conflictOf(a);
    const risky = riskyIn(a.binding, shard.risk);
    const warnings = [
      conflict ? h('div', { class: 'hint small warn-text' }, t('actions.conflict', { actions: conflict.actions.filter((id) => id !== a.id).map(labelOf).join(', ') })) : null,
      risky ? h('div', { class: 'hint small warn-text' }, t('actions.system')) : null,
      keys && v.taken[keys] === true ? h('div', { class: 'hint small warn-text' }, t('actions.taken')) : null,
      lostSound ? h('div', { class: 'hint small warn-text' }, t('sound.missingHint')) : null,
    ];
    const shown = capturing && v.capture.preview ? { keys: v.capture.preview } : a.binding;
    return h('div', { class: 'action-row' + (capturing ? ' capturing' : '') },
      h('div', { class: 'action-head' },
        h('div', { class: 'grow' },
          h('div', { class: 'name' }, a.label, a.pending ? h('span', { class: 'badge warn' }, t('actions.pendingBadge')) : null),
          h('div', { class: 'meta' }, !a.custom ? (a.default ? t('actions.byDefault') : t({ open: 'actions.openChoose', sound: 'actions.soundChoose' }[a.kind] || 'actions.noDefault'))
            : !a.binding ? t('actions.cleared')
              : a.default ? t('actions.customOf', { keys: bindingLabel(a.default) }) : t('actions.customNoDefault'))),
        h('span', { class: 'key' + (shown ? '' : ' empty') + (risky || lostSound ? ' danger' : '') },
          shown ? bindingLabel(shown) : t(pickKind(a) ? 'actions.noneOpen' : 'actions.none')),
        h('div', { class: 'action-buttons' },
        h('button', { class: 'btn small' + (capturing ? ' primary' : ''), onclick: () => (capturing ? stopActionCapture() : startActionCapture(a.id)) },
          capturing ? t('editor.capturing') : t('actions.change')),
        h('button', { class: 'btn small' + (choosing ? ' on' : ''), onclick: () => { v.chooser = choosing ? null : a.id; v.macro = null; v.opener = null; v.soundPick = null; drawActions(); } }, t('editor.chooseKey')),
        h('button', { class: 'btn small' + (editing ? ' on' : ''), onclick: () => (editing ? closeMacro() : openMacro(a)) }, t('actions.macro')),
        h('button', { class: 'btn small' + (opening ? ' on' : ''), onclick: () => (opening ? closeOpener() : openOpener(a)) }, t('actions.open')),
        h('button', { class: 'btn small' + (picking ? ' on' : ''), onclick: () => {
          v.soundPick = picking ? null : a.id;
          v.chooser = null; v.macro = null; v.opener = null; v.capture = null;
          drawActions();
        } }, t('actions.sound')),
        // Without a default, removing it is going back to how the shard left it
        a.binding ? h('button', { class: 'btn small', onclick: () => setActionKey(a.id, a.default ? { none: true } : null) }, t('actions.clear')) : null,
        a.custom && a.default ? h('button', { class: 'btn small', onclick: () => setActionKey(a.id, null) }, t('actions.restore')) : null)),
      a.binding && a.binding.macro && !editing ? h('div', { class: 'hint small macro-sum' }, M.summary(a.binding.macro, t, keyLabel)) : null,
      a.binding && a.binding.open && !opening ? h('div', { class: 'hint small macro-sum' }, a.binding.open.target) : null,
      warnings,
      capturing ? h('div', { class: 'hint small' }, t('editor.captureHint')) : null,
      choosing ? chooser(keys || '', (combo) => { v.chooser = null; setActionKey(a.id, { keys: combo }); }) : null,
      editing ? macroEditor(a) : null,
      opening ? opener(a) : null,
      picking ? soundPicker(a) : null);
  }

  // "Sound": one of the PC's sounds (Ajustes → Sounds), each with ▶ to hear it first, or a new one
  // added from here. The tablet only learns that the action plays a sound.
  function soundPicker(a) {
    const list = state.sounds?.list || [];
    const use = (id) => { v.soundPick = null; setActionKey(a.id, { sound: id }); };
    const add = async () => {
      const r = await addSoundsFromDialog();
      if (r && r.added.length === 1) use(r.added[0]);
    };
    return h('div', { class: 'ed-chooser sound-picker' },
      h('div', { class: 'hint small' }, t('sound.pickHint')),
      list.length ? h('div', { class: 'sound-list' }, list.map((s) => h('div', { class: 'sound-item' + (a.binding && a.binding.sound === s.id ? ' current' : '') },
        h('button', { class: 'btn small', 'aria-label': t('sound.play', { name: s.name }), title: t('sound.play', { name: s.name }), onclick: () => previewSound(s.id) }, '▶'),
        h('span', { class: 'grow' }, s.name),
        h('span', { class: 'hint small' }, fmtSeconds(s.duration)),
        h('button', { class: 'btn small primary', onclick: () => use(s.id) }, t('actions.use'))))) : h('div', { class: 'hint small' }, t('sound.none')),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: add }, t('sound.add')),
        h('button', { class: 'btn small', onclick: () => { v.soundPick = null; drawActions(); } }, t('action.cancel'))));
  }

  // "Open": an installed program (with a search), another program, a file or a folder from a
  // dialog, or a web address. Whatever is picked opens on this PC; the tablet only sees its name.
  function opener(a) {
    const o = v.opener;
    const use = (open) => { if (!open) return; v.opener = null; setActionKey(a.id, { open }); };
    const tabs = ['app', 'file', 'folder', 'url'].map((tab) => h('button', {
      class: 'btn small' + (o.tab === tab ? ' on' : ''), 'aria-pressed': String(o.tab === tab), onclick: () => { o.tab = tab; drawActions(); if (tab === 'app') loadApps(); },
    }, t('open.tab.' + tab)));
    const pick = async (kind) => { const r = await call(api.pickOpen, kind); if (r && r.ok && r.open) use(r.open); };
    let body;
    if (o.tab === 'app') {
      // The search filters the list in place, so the box keeps its focus while typing
      const list = h('div', { class: 'open-apps' }, o.apps === null ? h('div', { class: 'hint small' }, t('open.loading'))
        : !o.apps.length ? h('div', { class: 'hint small' }, t('open.noApps'))
          : o.apps.map((app) => h('button', { class: 'open-app', 'data-name': fold(app.name), onclick: () => use({ kind: 'app', target: app.target, name: app.name }) },
            app.icon ? h('img', { src: app.icon, alt: '' }) : h('span', { class: 'ico small' }, app.name.charAt(0).toUpperCase()), app.name)));
      const search = h('input', { type: 'search', class: 'grow-input', placeholder: t('open.search'), value: o.query,
        oninput: (e) => {
          o.query = e.target.value;
          const q = fold(o.query.trim());
          for (const el of list.querySelectorAll('.open-app')) el.hidden = !!q && !el.dataset.name.includes(q);
        } });
      setTimeout(() => { const q = fold(o.query.trim()); for (const el of list.querySelectorAll('.open-app')) el.hidden = !!q && !el.dataset.name.includes(q); });
      body = [h('div', { class: 'row' }, search, state.platform === 'win32' ? h('button', { class: 'btn small', onclick: () => pick('app') }, t('open.other')) : null),
        list, state.platform === 'win32' ? h('div', { class: 'hint small' }, t('open.storeNote')) : null];
    } else if (o.tab === 'file' || o.tab === 'folder') {
      body = h('div', { class: 'row' }, h('button', { class: 'btn small primary', onclick: () => pick(o.tab) }, t(o.tab === 'file' ? 'open.chooseFile' : 'open.chooseFolder')));
    } else {
      const err = h('div', { class: 'hint small warn-text', hidden: true }, t('open.urlInvalid'));
      const url = h('input', { type: 'url', class: 'grow-input', placeholder: 'https://', value: o.url, 'aria-label': t('open.url'), oninput: (e) => { o.url = e.target.value; err.hidden = true; } });
      const name = h('input', { type: 'text', class: 'grow-input', maxlength: 100, placeholder: t('open.urlName'), value: o.name, 'aria-label': t('open.urlName'), oninput: (e) => { o.name = e.target.value; } });
      const go = () => {
        let ok = false;
        try { ok = ['http:', 'https:'].includes(new URL(o.url.trim()).protocol); } catch { ok = false; }
        if (!ok) { err.hidden = false; return; }
        use({ kind: 'url', target: o.url.trim(), name: o.name.trim() });
      };
      body = [h('div', { class: 'row' }, url), h('div', { class: 'row' }, name, h('button', { class: 'btn small primary', onclick: go }, t('actions.use'))), err];
    }
    return h('div', { class: 'ed-chooser opener' },
      h('div', { class: 'hint small' }, t('open.hint')),
      h('div', { class: 'row' }, tabs),
      body,
      h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: closeOpener }, t('action.cancel'))));
  }

  // The macro editor, under its action's row: one line per step, then add, status and save. Edits a
  // copy (v.macro.steps); the PC checks it again when it's saved.
  function macroEditor(a) {
    const m = v.macro;
    const status = h('div', { class: 'hint small', role: 'status' });
    const save = h('button', { class: 'btn small primary', onclick: () => {
      const steps = m.steps.map((st) => (st.wait !== undefined ? { wait: st.wait } : st.text !== undefined ? { text: st.text } : { keys: st.keys }));
      v.macro = null;
      setActionKey(a.id, { macro: steps });
    } }, t('macro.save'));
    // Typing in a field updates only the status, so the field keeps its focus
    const refresh = () => {
      const found = M.problems(m.steps);
      const tot = M.totals(m.steps);
      status.textContent = found.length ? found.map((p) => t('macro.error.' + p.code, p.vars)).join(' ')
        : t('macro.status', { count: m.steps.length, seconds: (tot.waits / 1000).toLocaleString(state.locale), chars: tot.chars, max: M.LIMITS.text });
      status.classList.toggle('warn-text', found.length > 0);
      save.disabled = found.length > 0;
    };
    const move = (i, d) => { [m.steps[i], m.steps[i + d]] = [m.steps[i + d], m.steps[i]]; m.chooser = null; drawActions(); };
    const kind = (st) => (st.keys !== undefined ? 'keys' : st.wait !== undefined ? 'wait' : 'text');
    const step = (st, i) => {
      let body;
      if (st.keys !== undefined) {
        const cap = v.capture && v.capture.action === a.id && v.capture.step === i;
        const combo = cap && v.capture.preview ? v.capture.preview : st.keys;
        body = [
          h('span', { class: 'key' + (combo ? '' : ' empty') + (combo && shard.risk.dangerous.includes(combo) ? ' danger' : '') }, combo ? keyLabel(combo) : t('actions.none')),
          h('button', { class: 'btn small' + (cap ? ' primary' : ''), onclick: () => (cap ? stopActionCapture() : startActionCapture(a.id, i)) },
            cap ? t('editor.capturing') : t('actions.change')),
          h('button', { class: 'btn small' + (m.chooser === i ? ' on' : ''), onclick: () => { m.chooser = m.chooser === i ? null : i; drawActions(); } }, t('editor.chooseKey')),
        ];
      } else if (st.wait !== undefined) {
        body = [
          h('input', { type: 'number', class: 'macro-wait', min: M.LIMITS.waitMin, max: M.LIMITS.waitMax, step: 10, value: st.wait,
            'aria-label': t('macro.step.wait'), oninput: (e) => { st.wait = Number(e.target.value); refresh(); } }),
          h('span', { class: 'meta' }, t('macro.ms')),
        ];
      } else {
        body = [h('input', { type: 'text', class: 'grow-input', value: st.text, maxlength: M.LIMITS.text, placeholder: t('macro.textPlaceholder'),
          'aria-label': t('macro.step.text'), oninput: (e) => { st.text = e.target.value; refresh(); } })];
      }
      return [
        h('div', { class: 'macro-step' },
          h('span', { class: 'macro-kind' }, t('macro.step.' + kind(st))),
          body,
          st.text === undefined ? h('span', { class: 'grow' }) : null, // a text field grows itself
          h('button', { class: 'btn small', disabled: i === 0, title: t('macro.up'), 'aria-label': t('macro.up'), onclick: () => move(i, -1) }, '↑'),
          h('button', { class: 'btn small', disabled: i === m.steps.length - 1, title: t('macro.down'), 'aria-label': t('macro.down'), onclick: () => move(i, 1) }, '↓'),
          h('button', { class: 'btn small', title: t('macro.remove'), 'aria-label': t('macro.remove'), onclick: () => { m.steps.splice(i, 1); m.chooser = null; drawActions(); } }, '✕')),
        m.chooser === i ? chooser(st.keys, (combo) => { st.keys = combo; m.chooser = null; drawActions(); }) : null,
      ];
    };
    const full = m.steps.length >= M.LIMITS.steps;
    const add = (st, capture) => {
      m.steps.push(st);
      if (capture) startActionCapture(a.id, m.steps.length - 1); else drawActions();
    };
    const box = h('div', { class: 'ed-chooser macro-editor' },
      h('div', { class: 'hint small' }, t('macro.hint')),
      m.steps.map(step),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', disabled: full, onclick: () => add({ keys: '' }, true) }, t('macro.add.keys')),
        h('button', { class: 'btn small', disabled: full, onclick: () => add({ wait: 100 }) }, t('macro.add.wait')),
        h('button', { class: 'btn small', disabled: full, onclick: () => add({ text: '' }) }, t('macro.add.text'))),
      status,
      h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: closeMacro }, t('action.cancel')), save));
    refresh();
    return box;
  }

  // Modifiers and one key from the list: for what can't be captured (Win, Alt+Tab…)
  function chooser(current, onUse) {
    const { mods, keys } = K.split(current);
    const checks = K.MODIFIERS.map((m) => h('input', { type: 'checkbox', checked: mods.includes(m) }));
    const select = h('select', { 'aria-label': t('editor.key') },
      h('option', { value: '' }, t('editor.noMainKey')),
      Object.entries(K.GROUPS).map(([group, names]) => h('optgroup', { label: t('keys.group.' + group) },
        names.map((n) => h('option', { value: n, selected: n === keys[0] }, K.label(n, state.platform))))));
    const use = () => {
      const combo = K.join(K.MODIFIERS.filter((m, i) => checks[i].checked), [select.value]);
      if (combo) onUse(combo);
    };
    return h('div', { class: 'ed-chooser' },
      h('div', { class: 'row' }, K.MODIFIERS.map((m, i) => h('label', { class: 'ed-check' }, checks[i], ' ', K.label(m, state.platform)))),
      h('div', { class: 'row' }, select, h('button', { class: 'btn small primary', onclick: use }, t('actions.use'))));
  }

  // Grouped as the shard groups them; actions without a group first, with no heading
  const groups = [];
  for (const a of shown) {
    const name = a.group || '';
    let g = groups.find((x) => x.name === name);
    if (!g) groups.push(g = { name, actions: [] });
    g.actions.push(a);
  }
  const openByDefault = shard.actions.length <= 40 || !!q || v.filter !== 'all';
  const list = groups.map((g) => {
    if (!g.name) return g.actions.map(row);
    const open = v.open.has(g.name) || (openByDefault && !v.closed.has(g.name));
    const details = h('details', { class: 'action-group', open },
      h('summary', null, g.name, ' ', h('span', { class: 'meta' }, String(g.actions.length))),
      open ? g.actions.map(row) : null);
    details.addEventListener('toggle', () => {
      if (details.open) { v.open.add(g.name); v.closed.delete(g.name); } else { v.open.delete(g.name); v.closed.add(g.name); }
      if (details.open && !details.querySelector('.action-row')) drawActions();
    });
    return details;
  });

  // Keep the search box focused (and its caret) across redraws
  const searchFocused = document.activeElement && document.activeElement.id === 'actions-search';
  const caret = searchFocused ? document.activeElement.selectionStart : null;
  const search = many ? h('input', {
    id: 'actions-search', type: 'search', class: 'grow-input', value: v.query, placeholder: t('actions.search'),
    oninput: (e) => { v.query = e.target.value; drawActions(); },
  }) : null;
  const filter = many ? h('select', { 'aria-label': t('actions.filter'), onchange: (e) => { v.filter = e.target.value; drawActions(); } },
    ['all', 'unassigned', 'custom'].map((f) => h('option', { value: f, selected: v.filter === f }, t('actions.filter.' + f)))) : null;

  const reset = async () => { await call(api.resetShardActions, v.id); if (actionsView === v) drawActions(); };
  fill($('dialog'),
    h('div', { class: 'label' }, t('actions.title')),
    h('h3', null, shard.name || shard.id),
    h('div', { class: 'hint small' }, t('actions.hint')),
    shard.pendingActions.length ? h('div', { class: 'warnbox warn' }, t('actions.pending', { count: shard.pendingActions.length }), ' ',
      h('button', { class: 'btn small', onclick: () => { closeActions(); review(approvalView(shard), 'approve'); } }, t('shards.review'))) : null,
    many ? h('div', { class: 'row' }, search, filter) : null,
    h('div', { class: 'action-list' }, list.length ? list : h('div', { class: 'hint small' }, t('actions.noResults'))),
    h('div', { class: 'buttons' },
      shard.actions.some((a) => a.custom) ? h('button', { class: 'btn', onclick: reset }, t('actions.restoreAll')) : null,
      h('button', { class: 'btn primary', onclick: closeActions }, t('action.close'))));
  if (searchFocused) { $('actions-search').focus(); $('actions-search').setSelectionRange(caret, caret); }
}

// "Change" collects the keys pressed until every key is released, as the shard editor does:
// modifiers, then the other keys in the order they went down
let layoutMap = null;
function refreshLayout() {
  if (navigator.keyboard && navigator.keyboard.getLayoutMap) {
    navigator.keyboard.getLayoutMap().then((m) => { layoutMap = m; }).catch(() => {});
  }
}
// `step`: capture for that step of the macro being edited instead of the action itself
function startActionCapture(actionId, step) {
  actionsView.capture = { action: actionId, step, mods: [], keys: [], down: new Set(), preview: '' };
  actionsView.chooser = null;
  actionsView.opener = null;
  actionsView.soundPick = null;
  if (actionsView.macro) actionsView.macro.chooser = null;
  refreshLayout();
  drawActions();
}

// Starts from the action's macro, or from its keys as the first step
function openMacro(a) {
  const b = a.binding;
  const steps = b && b.macro ? b.macro.map((st) => ({ ...st })) : [{ keys: (b && b.keys) || '' }];
  actionsView.macro = { action: a.id, steps, chooser: null };
  actionsView.chooser = null;
  actionsView.opener = null;
  actionsView.soundPick = null;
  actionsView.capture = null;
  drawActions();
}
function closeMacro() {
  actionsView.macro = null;
  actionsView.capture = null;
  drawActions();
}

// The "Open" picker starts on the kind of what the action opens now, else on the program list
function openOpener(a) {
  const cur = a.binding && a.binding.open;
  actionsView.opener = { action: a.id, tab: cur ? cur.kind : 'app', apps: null, query: '', url: cur && cur.kind === 'url' ? cur.target : '', name: cur && cur.kind === 'url' ? cur.name : '' };
  actionsView.macro = null;
  actionsView.chooser = null;
  actionsView.capture = null;
  actionsView.soundPick = null;
  drawActions();
  if (actionsView.opener.tab === 'app') loadApps();
}
function closeOpener() {
  actionsView.opener = null;
  drawActions();
}
// Read each time the list is shown: it takes a moment, so the picker draws first
async function loadApps() {
  const o = actionsView && actionsView.opener;
  if (!o || o.apps !== null || o.loading) return;
  o.loading = true;
  const r = await call(api.installedApps);
  o.loading = false;
  if (actionsView && actionsView.opener === o) { o.apps = r && r.ok ? r.apps : []; drawActions(); }
}
function stopActionCapture() {
  if (!actionsView) return;
  actionsView.capture = null;
  drawActions();
}
const MODIFIER_FLAGS = { ctrl: 'ctrlKey', shift: 'shiftKey', alt: 'altKey', win: 'metaKey' };
window.addEventListener('keydown', (e) => {
  const c = actionsView && actionsView.capture;
  if (!c) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  const r = K.fromEvent(e, state.platform, layoutMap);
  if (r.unknown) { stopActionCapture(); toast(t('editor.keyUnknown', { key: r.unknown }), true); return; }
  const got = r.modifier !== undefined ? { mods: r.mods, keys: [] } : K.split(r.combo);
  for (const m of got.mods) if (!c.mods.includes(m)) c.mods.push(m);
  for (const k of got.keys) if (!c.keys.includes(k) && c.keys.length < K.MAX_KEYS) c.keys.push(k);
  c.down.add(e.code);
  const combo = K.join(c.mods, c.keys);
  if (combo.length > K.MAX_LENGTH) { stopActionCapture(); toast(t('editor.comboTooLong'), true); return; }
  c.preview = combo;
  drawActions();
}, true);
window.addEventListener('keyup', (e) => {
  const c = actionsView && actionsView.capture;
  if (!c) return;
  e.preventDefault();
  c.down.delete(e.code);
  // A modifier whose release the system kept (Win often) still ends the capture once it's up
  for (const code of [...c.down]) {
    const m = K.fromEvent({ code, key: '' }, state.platform).modifier;
    if (m && !e[MODIFIER_FLAGS[m]]) c.down.delete(code);
  }
  if (!c.down.size && (c.mods.length || c.keys.length)) {
    const combo = K.join(c.mods, c.keys);
    actionsView.capture = null;
    const m = actionsView.macro;
    if (c.step !== undefined && m && m.steps[c.step]) { m.steps[c.step].keys = combo; drawActions(); } else if (c.step === undefined) setActionKey(c.action, { keys: combo });
  }
}, true);
window.addEventListener('blur', () => { if (actionsView && actionsView.capture) stopActionCapture(); });

/* ---------- Apps editor: where a shard may act ---------- */

const sameApp = (a, b) => (a.exe && b.exe ? a.exe.toLowerCase() === b.exe.toLowerCase() : a.match && b.match && a.match.toLowerCase() === b.match.toLowerCase());

function appRow(a, onRemove) {
  return h('div', { class: 'app-row' },
    a.icon ? h('img', { class: 'app-icon', src: a.icon, alt: '' }) : h('div', { class: 'ico small' }, (a.name || a.match || '?').charAt(0).toUpperCase()),
    h('div', { class: 'grow' },
      h('div', { class: 'name' }, a.name || a.match),
      h('div', { class: 'meta' }, a.exe ? a.exe : t('apps.textRule', { text: a.match }))),
    onRemove ? h('button', { class: 'btn small', onclick: onRemove }, t('apps.remove')) : null);
}

// Edits a copy; nothing is saved until "Save"
function appsEditor(shard) {
  const ed = {
    mode: shard.appEntries.length ? 'only' : 'any',
    apps: shard.appEntries.map((a) => ({ ...a })),
    open: null, // open apps, once listed
    counting: 0,
  };
  const add = (a) => { if (!ed.apps.some((x) => sameApp(x, a))) ed.apps.push(a); ed.mode = 'only'; draw(); };

  async function listOpen() {
    const r = await call(api.listOpenApps);
    if (r && r.ok) { ed.open = r.apps || []; draw(); }
  }
  function detect() {
    ed.counting = 5;
    draw();
    const timer = setInterval(async () => {
      ed.counting--;
      if (ed.counting > 0) return draw();
      clearInterval(timer);
      draw();
      const r = await call(api.detectApp);
      if (r && r.ok && r.app) add(r.app);
    }, 1000);
  }
  async function save() {
    const rule = ed.mode === 'any' ? { mode: 'any' } : { mode: 'only', apps: ed.apps.map(({ icon, ...a }) => a) };
    const r = await call(api.setShardApps, shard.id, rule);
    if (r && r.ok) { closeModal(); toast(t('apps.saved', { name: shard.name || shard.id })); }
  }
  async function reset() {
    const r = await call(api.resetShardApps, shard.id);
    if (r && r.ok) { closeModal(); toast(t('apps.restored', { name: shard.name || shard.id })); }
  }

  function draw() {
    const textInput = h('input', { class: 'grow-input', maxlength: '100', placeholder: t('apps.textPlaceholder') });
    const addText = () => { const v = textInput.value.trim(); if (v) add({ match: v }); };
    textInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addText(); });
    const choice = (mode, label, hint) => h('button', {
      class: 'choice' + (ed.mode === mode ? ' on' : ''), 'aria-pressed': String(ed.mode === mode),
      onclick: () => { ed.mode = mode; draw(); },
    }, h('b', null, label), h('span', null, hint));

    fill($('dialog'),
      h('div', { class: 'label' }, t('apps.title')),
      h('h3', null, shard.name || shard.id),
      h('div', { class: 'choices' },
        choice('any', t('apps.modeAny'), t('apps.modeAnyHint')),
        choice('only', t('apps.modeOnly'), t('apps.modeOnlyHint'))),
      ed.mode === 'only' ? [
        ed.apps.length
          ? h('div', { class: 'app-list' }, ed.apps.map((a) => appRow(a, () => { ed.apps = ed.apps.filter((x) => x !== a); draw(); })))
          : h('div', { class: 'warnbox warn' }, t('apps.empty')),
        h('div', { class: 'row' },
          state.detection === 'title' ? null : h('button', { class: 'btn small', onclick: listOpen }, t('apps.pickOpen')),
          h('button', { class: 'btn small', disabled: ed.counting > 0, onclick: detect },
            ed.counting > 0 ? t('apps.detecting', { seconds: ed.counting }) : t('apps.detect'))),
        ed.counting > 0 ? h('div', { class: 'hint small' }, t('apps.detectHint')) : null,
        ed.open ? h('div', { class: 'section' },
          h('div', { class: 'label' }, t('apps.openTitle')),
          ed.open.length
            ? h('div', { class: 'app-list' }, ed.open.filter((a) => !ed.apps.some((x) => sameApp(x, a))).map((a) =>
              h('div', { class: 'app-row' },
                a.icon ? h('img', { class: 'app-icon', src: a.icon, alt: '' }) : h('div', { class: 'ico small' }, a.name.charAt(0)),
                h('div', { class: 'grow' }, h('div', { class: 'name' }, a.name), h('div', { class: 'meta' }, a.exe)),
                h('button', { class: 'btn small primary', onclick: () => add(a) }, t('apps.add')))))
            : h('div', { class: 'hint small' }, t('apps.noneOpen'))) : null,
        h('div', { class: 'section' },
          h('div', { class: 'label' }, t('apps.textTitle')),
          h('div', { class: 'row' }, textInput, h('button', { class: 'btn small', onclick: addText }, t('apps.add'))),
          h('div', { class: 'hint small' }, state.detection === 'title' ? t('apps.titleOnly') : t('apps.textHint'))),
      ] : null,
      shard.suggestedApps.length ? h('div', { class: 'hint small' },
        t('apps.suggested', { apps: shard.suggestedApps.map((a) => a.name || a.exe || a.match).join(', ') })) : null,
      h('div', { class: 'buttons' },
        shard.customApps ? h('button', { class: 'btn', onclick: reset }, t('apps.restore')) : null,
        h('button', { class: 'btn', onclick: closeModal }, t('action.cancel')),
        h('button', { class: 'btn primary', disabled: ed.mode === 'only' && !ed.apps.length, onclick: save }, t('action.save'))),
    );
  }

  draw();
  $('modal').hidden = false;
  $('modal').onclick = (e) => { if (e.target === $('modal')) closeModal(); };
}

/* ---------- Settings ---------- */

function toggle(key, label, hint) {
  return h('div', { class: 'setting' },
    h('div', { class: 'grow' }, h('label', { for: 'set-' + key }, label), hint ? h('div', { class: 'hint small' }, hint) : null),
    h('label', { class: 'switch' },
      h('input', { type: 'checkbox', id: 'set-' + key, checked: !!state.settings[key], onchange: (e) => call(api.setSetting, key, e.target.checked) }),
      h('span')));
}

function renderSettings() {
  const p = $('tab-settings');
  const portInput = h('input', { class: 'port', type: 'number', min: '1024', max: '65535', value: String(state.settings.port) });
  fill(p,
    h('div', { class: 'setting' },
      h('div', { class: 'grow' },
        h('label', { for: 'set-language' }, t('settings.language')),
        // Languages translated by AI say so, with a way to propose a fix
        state.machineTranslated ? h('div', { class: 'hint small' }, t('settings.languageMachine')) : null,
        state.machineTranslated ? h('button', { class: 'btn small', onclick: () => call(api.openLink, 'translation') }, t('settings.languageFix')) : null),
      h('select', { id: 'set-language', onchange: (e) => call(api.setSetting, 'language', e.target.value) },
        ['auto', ...state.languages].map((l) => h('option', { value: l, selected: state.settings.language === l }, t('settings.language.' + l))))),
    h('div', { class: 'setting' },
      h('div', { class: 'grow' }, h('label', null, t('settings.port')), h('div', { class: 'hint small' }, t('settings.portHint'))),
      portInput,
      h('button', { class: 'btn small', onclick: () => call(api.setSetting, 'port', Number(portInput.value)) }, t('action.save'))),
    toggle('confirmDevices', t('settings.confirmDevices'), t('settings.confirmDevicesHint')),
    toggle('closeToTray', t('settings.closeToTray'), t('settings.closeToTrayHint')),
    toggle('openAtLogin', t('settings.openAtLogin'), t('settings.openAtLoginHint')),
    toggle('allowAppsFromTablet', t('settings.allowAppsFromTablet'), t('settings.allowAppsFromTabletHint')),
    // On Linux the panel always stays on top (see openPanel in main.js), so the choice is hidden
    state.platform === 'linux' ? null : toggle('panelAlwaysOnTop', t('settings.panelAlwaysOnTop'), t('settings.panelAlwaysOnTopHint')),
    toggle('panelAutoSwitch', t('settings.panelAutoSwitch'), t('settings.panelAutoSwitchHint')),
    toggle('allowPublicNetworks', t('settings.publicNetworks'), t('settings.publicNetworksHint')),
    renderSounds(),
    h('h2', null, t('settings.folders')),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: () => api.openPath('shards') }, t('shards.openShardsFolder')),
      h('button', { class: 'btn small', onclick: () => api.openPath('data') }, t('settings.openData'))),
    h('h2', null, t('backup.title')),
    h('p', { class: 'hint small' }, t('backup.hint')),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: exportBackup }, t('backup.export')),
      h('button', { class: 'btn small', onclick: importBackup }, t('backup.import'))),
    renderAbout(),
  );
}

/* ---------- Sounds ---------- */

// The audio outputs, asked of the sound window once the list is first shown: null until then
let soundOutputs = null;
let soundOutputsLoading = false;
async function loadSoundOutputs() {
  if (soundOutputsLoading) return;
  soundOutputsLoading = true;
  const r = await api.soundOutputs().catch(() => []);
  soundOutputsLoading = false;
  soundOutputs = Array.isArray(r) ? r : [];
  if (tab === 'settings') renderSettings();
}

async function previewSound(id) {
  const r = await api.playSound(id).catch(() => null);
  if (!r || !r.ok) toast(t(r && r.reason === 'missing' ? 'sound.missing' : 'sound.playFailed'), true);
}

// The file dialog, then what came in and what didn't: { added: [id], refused: [{ name, reason }] }
async function addSoundsFromDialog() {
  const r = await call(api.addSounds);
  if (!r || !r.ok) return null;
  if (r.refused.length) toast(r.refused.map((x) => t('sound.refused.' + x.reason, { name: x.name })).join('\n'), true);
  else if (r.added.length) toast(t('sound.added', { count: r.added.length }));
  return r;
}

// Ajustes → Sounds: where they play, the list (try, volume, remove) and how much room is left
function renderSounds() {
  const S = state.sounds || { list: [], total: 0, max: 0 };
  if (soundOutputs === null && S.list.length) loadSoundOutputs();
  const current = state.settings.soundOutput || '';
  const outs = soundOutputs || [];
  const unknown = current && soundOutputs !== null && !outs.some((o) => o.id === current);
  const output = h('select', { id: 'set-soundOutput', onchange: (e) => call(api.setSetting, 'soundOutput', e.target.value) },
    h('option', { value: '', selected: !current }, t('sound.outputDefault')),
    outs.map((o, i) => h('option', { value: o.id, selected: o.id === current }, o.label || t('sound.outputN', { n: i + 1 }))),
    unknown ? h('option', { value: current, selected: true }, t('sound.outputGone')) : null);
  return [
    h('h2', null, t('sound.title')),
    h('p', { class: 'hint small' }, t('sound.hint', { size: fmtSize(state.sounds?.fileMax || 0), seconds: state.sounds?.seconds || 0, total: fmtSize(S.max) })),
    h('div', { class: 'setting' },
      h('div', { class: 'grow' }, h('label', { for: 'set-soundOutput' }, t('sound.output')), h('div', { class: 'hint small' }, t('sound.outputHint'))),
      output),
    S.list.length ? h('div', { class: 'sound-list' }, S.list.map((s) => h('div', { class: 'sound-item' },
      h('button', { class: 'btn small', 'aria-label': t('sound.play', { name: s.name }), title: t('sound.play', { name: s.name }), onclick: () => previewSound(s.id) }, '▶'),
      h('div', { class: 'grow' }, h('div', null, s.name), h('div', { class: 'hint small' }, fmtSeconds(s.duration) + ' · ' + fmtSize(s.bytes))),
      h('label', { class: 'sound-volume' }, t('sound.volume'),
        h('input', { type: 'range', min: '0', max: '100', step: '5', value: String(Math.round(s.volume * 100)), 'aria-label': t('sound.volumeOf', { name: s.name }),
          onchange: (e) => call(api.setSoundVolume, s.id, Number(e.target.value) / 100) })),
      h('button', { class: 'btn small', onclick: () => call(api.removeSound, s.id) }, t('actions.clear'))))) : h('p', { class: 'hint small' }, t('sound.none')),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: addSoundsFromDialog }, t('sound.add')),
      S.list.length ? h('button', { class: 'btn small', onclick: () => api.stopSounds() }, t('sound.stop')) : null,
      h('span', { class: 'hint small' }, t('sound.used', { used: fmtSize(S.total || 0), max: fmtSize(S.max) }))),
  ];
}

/* ---------- Backups ---------- */

// With sounds in the library, first ask whether they go in (ticked by default; they can be large)
async function exportBackup() {
  const S = state.sounds || { list: [], total: 0 };
  if (!S.list.length) return saveBackup({ sounds: false });
  const box = h('input', { type: 'checkbox', checked: true });
  fill($('dialog'),
    h('div', { class: 'label' }, t('backup.exportTitle')),
    h('label', { class: 'ed-check' }, box, ' ', t('backup.withSounds', { size: fmtSize(S.total) })),
    h('div', { class: 'hint small' }, t('backup.withSoundsHint')),
    h('div', { class: 'buttons' },
      h('button', { class: 'btn', onclick: closeModal }, t('action.cancel')),
      h('button', { class: 'btn primary', onclick: () => { const sounds = box.checked; closeModal(); saveBackup({ sounds }); } }, t('backup.export'))));
  $('modal').hidden = false;
  $('modal').onclick = (e) => { if (e.target === $('modal')) closeModal(); };
}
async function saveBackup(opts) {
  const r = await call(api.exportBackup, opts);
  if (r && r.ok && r.saved) toast(t('backup.saved'));
}

// Settings that change who can reach this PC or what tablets may do: flagged in the summary
const SECURITY_SETTINGS = ['port', 'allowPublicNetworks', 'confirmDevices', 'allowAppsFromTablet'];
const settingLabel = (key) => t({ allowPublicNetworks: 'settings.publicNetworks' }[key] || 'settings.' + key);
function settingValue(key, v) {
  if (typeof v === 'boolean') return v ? t('backup.on') : t('backup.off');
  if (key === 'language') return t('settings.language.' + v);
  return String(v);
}

// Reads a backup and shows what importing it would change; nothing is applied before "Import"
async function importBackup() {
  const r = await call(api.pickBackup);
  if (!r || !r.ok || !r.summary) return;
  const s = r.summary;
  const name = (id) => (state.shards.find((x) => x.id === id) || {}).name || id;
  const cancel = () => { api.cancelBackup(s.id); closeModal(); };
  // What actions open was picked on another PC: restored only if ticked
  const opens = h('input', { type: 'checkbox' });
  const apply = async () => {
    const withOpens = opens.checked;
    closeModal();
    const res = await call(api.applyBackup, s.id, { opens: withOpens });
    if (res && res.ok && !s.install.length) toast(t('backup.done'));
  };
  const risky = s.settings.some((x) => SECURITY_SETTINGS.includes(x.key));
  const nothing = !s.settings.length && !s.rules && !s.install.length && !s.states && !s.actionKeys.length && !s.actionOpens.length && !s.sounds.length;
  fill($('dialog'),
    h('div', { class: 'label' }, t('backup.summaryTitle')),
    h('div', { class: 'meta' }, t('backup.from', { version: s.appVersion || '?', date: s.createdAt ? fmtDate(s.createdAt) : '?' })),
    nothing ? h('div', { class: 'hint small' }, t('backup.nothing')) : null,
    s.settings.length ? h('div', { class: 'section' },
      h('div', { class: 'label' }, t('backup.settings', { count: s.settings.length })),
      risky ? h('div', { class: 'warnbox warn' }, t('backup.securityNote')) : null,
      s.settings.map((x) => h('div', { class: SECURITY_SETTINGS.includes(x.key) ? 'backup-change risky' : 'backup-change' },
        settingLabel(x.key) + ': ' + settingValue(x.key, x.from) + ' → ' + settingValue(x.key, x.to)))) : null,
    s.rules ? h('div', { class: 'hint small' }, t('backup.rules', { count: s.rules })) : null,
    s.states ? h('div', { class: 'hint small' }, t('backup.states', { count: s.states })) : null,
    s.actionKeys.length ? h('div', { class: 'section' },
      h('div', { class: 'label' }, t('backup.actionKeys', { count: s.actionKeys.length })),
      s.riskyActionKeys.length ? h('div', { class: 'warnbox warn' }, t('backup.actionKeysRisky')) : null,
      h('div', { class: 'action-review-list' }, s.actionKeys.map((a) => {
        const b = a.keys ? { keys: a.keys } : a.macro ? { macro: a.macro } : a.sound ? { sound: a.sound } : null;
        // A sound named as the backup names it: it may not be in this PC's library yet
        const label = a.sound ? (a.soundName ? t('sound.chip', { name: a.soundName }) : t('sound.missing')) : bindingLabel(b);
        return h('div', { class: 'action-review' },
          h('span', null, a.shard + ' · ' + a.action),
          b ? h('span', { class: 'key' + (riskyIn(b, { dangerous: s.riskyActionKeys }) ? ' danger' : '') }, label) : h('span', { class: 'hint small' }, t('review.noActionKey')),
          b && b.macro ? h('div', { class: 'macro-sum' }, M.summary(b.macro, t, keyLabel)) : null);
      }))) : null,
    s.actionOpens.length ? h('div', { class: 'section' },
      h('div', { class: 'label' }, t('backup.actionOpens', { count: s.actionOpens.length })),
      h('div', { class: 'action-review-list' }, s.actionOpens.map((a) => h('div', { class: 'action-review' },
        h('span', null, a.shard + ' · ' + a.action),
        h('span', { class: 'key' }, bindingLabel({ open: a.open })),
        h('div', { class: 'macro-sum' }, a.open.target)))),
      h('label', { class: 'ed-check' }, opens, ' ', t('backup.restoreOpens'))) : null,
    s.sounds.length ? h('div', { class: 'section' },
      h('div', { class: 'label' }, t('backup.sounds', { count: s.sounds.length, size: fmtSize(s.sounds.reduce((n, x) => n + x.bytes, 0)) })),
      h('div', { class: 'hint small' }, s.sounds.map((x) => x.name).join(', '))) : null,
    s.install.length ? h('div', { class: 'section' },
      h('div', { class: 'label' }, t('backup.install', { count: s.install.length })),
      h('div', { class: 'hint small' }, t('backup.installHint')),
      h('div', null, s.install.join(', '))) : null,
    s.kept.length ? h('div', { class: 'hint small' }, t('backup.kept', { names: s.kept.map(name).join(', ') })) : null,
    h('div', { class: 'hint small' }, t('backup.never')),
    h('div', { class: 'buttons' },
      h('button', { class: 'btn', onclick: cancel }, t('action.cancel')),
      h('button', { class: 'btn primary', disabled: nothing, onclick: apply }, t('backup.apply'))),
  );
  $('modal').hidden = false;
  $('modal').onclick = (e) => { if (e.target === $('modal')) cancel(); };
}
api.onBackupDone(() => toast(t('backup.done')));

// What the last check for a new version found
function updateStatus() {
  const u = state.update;
  if (u.checking) return t('about.updateChecking');
  if (u.failed) return t('about.updateFailed');
  if (u.latest && u.newer) return t('update.available', { version: u.latest });
  if (u.latest) return t('about.updateLatest');
  return state.settings.checkUpdates ? t('about.updatePending') : t('about.updateOff');
}

// Version, links and what helps with a bug report. Links name a destination; main.js holds the URLs.
function renderAbout() {
  const link = (kind, label) => h('button', { class: 'btn small', onclick: () => call(api.openLink, kind) }, label);
  const copy = async () => { if ((await call(api.copyDiagnostics))?.ok !== false) toast(t('about.copied')); };
  const report = async () => { if ((await call(api.reportBug))?.ok !== false) toast(t('about.reportOpened')); };
  return [
    h('h2', null, t('about.title')),
    h('p', { class: 'about-version' }, t('about.version', { version: state.version })),
    h('p', { class: 'hint small' }, t('about.license')),
    h('div', { class: 'row' },
      link('website', t('about.website')),
      link('source', t('about.source')),
      link('security', t('about.security')),
      link('license', t('about.licenseLink')),
      state.thirdPartyLicenses ? h('button', { class: 'btn small', onclick: () => api.openPath('licenses') }, t('about.thirdParty')) : null),
    h('h2', null, t('about.supportTitle')),
    h('p', { class: 'hint small' }, t('about.supportHint')),
    h('div', { class: 'row' }, h('button', { class: 'btn small primary', onclick: () => call(api.openLink, 'donate') }, t('about.supportButton'))),
    h('h2', null, t('about.updates')),
    toggle('checkUpdates', t('settings.checkUpdates'), t('settings.checkUpdatesHint')),
    h('div', { class: 'row update-status' },
      h('span', { class: 'hint small grow' }, updateStatus()),
      state.update.latest && state.update.newer ? h('button', { class: 'btn small primary', onclick: () => call(api.openLink, 'download') }, t('update.download')) : null,
      h('button', { class: 'btn small', disabled: state.update.checking, onclick: () => call(api.checkUpdates) }, t('about.checkNow'))),
    h('h2', null, t('about.problems')),
    h('p', { class: 'hint small' }, t('about.problemsHint')),
    h('div', { class: 'row' },
      h('button', { class: 'btn small primary', onclick: report }, t('about.report')),
      h('button', { class: 'btn small', onclick: copy }, t('about.copy')),
      h('button', { class: 'btn small', onclick: () => api.openPath('logs') }, t('about.openLogs'))),
  ];
}

/* ---------- Drag and drop ---------- */

let dragDepth = 0;
document.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('drop').hidden = false; });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  const file = e.dataTransfer.files[0];
  if (!file) return;
  const p = api.pathForFile(file);
  if (/\.streamdeckprofile$/i.test(p)) { await call(api.importStreamDeck, p); return; }
  const r = await call(api.prepareInstall, p);
  if (r && r.ok && r.review) review(r.review, 'install');
});

/* ---------- Startup ---------- */

function render() {
  renderChrome();
  if (tab === 'connect') renderConnect();
  if (tab === 'devices') renderDevices();
  if (tab === 'shards') renderShards();
  if (tab === 'settings') renderSettings();
}

for (const b of document.querySelectorAll('.tab')) {
  b.addEventListener('click', () => { tab = b.dataset.tab; render(); });
}
$('pause').addEventListener('click', () => call(api.setPaused, !state.paused));
$('restartBtn').addEventListener('click', () => api.restart());
$('updateDownload').addEventListener('click', () => call(api.openLink, 'download'));
$('updateDismiss').addEventListener('click', () => call(api.dismissUpdate));
$('supportYes').addEventListener('click', () => { call(api.openLink, 'donate'); call(api.supportDone, true); });
$('supportNo').addEventListener('click', () => call(api.supportDone, false));

function apply(s) {
  state = s;
  clockOffset = s.now - Date.now();
  document.documentElement.lang = s.locale;
  // Don't rebuild a panel while the user is typing in it (renaming a device, for example)
  const typing = document.activeElement && document.activeElement.matches('input:not([type="checkbox"]), select');
  if (typing) renderChrome(); else render();
  // The Actions window follows the saved keys (unless the user is capturing or typing in it)
  if (actionsView && !$('modal').hidden && !actionsView.capture) drawActions();
}

api.onState(apply);
api.onReview((r) => { tab = 'shards'; render(); review(r, 'install'); });
api.getState().then(apply);
