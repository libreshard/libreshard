# LibreShard: project context

> Keep this file at the project root. It is context for Claude Code, Cursor or other assistants, and documentation for developers. If your tool expects another name, rename it (`CONTEXT.md`, `AGENTS.md`).

## 1. What it is

LibreShard is a desktop app (Electron) that turns a tablet into an extra control panel for the PC. The tablet only shows a web page. The PC is what presses the keys.

What sets it apart: the panel's content is made of **shards**, folders with HTML, CSS and JS that anyone can write and share. Nothing needs to be compiled, and the app's code doesn't need to be touched.

On the tablet, the user pairs the device once (scanning a QR or typing a short code), sees a **menu with every shard**, opens one full screen, and can switch shards or go back to the menu with a **floating button** in the top-left corner.

Each shard can be limited to certain applications. For example, a Photoshop shard only acts while Photoshop (or a similar app the user picks) is in the foreground. If a button is tapped with another app active, the PC does nothing and the tablet shows a notice.

Project language: code, comments and this file are in English. All UI text (PC window and tablet viewer) lives in `i18n/*.json` (English and Spanish by the maintainer; French and Brazilian Portuguese translated by AI, see `i18n/README.md`), following the system language (the tablet's, for the viewer) with English as the fallback, unless a language is chosen in the PC's settings. `README.md` is in English with `README.es.md` alongside. The maintainer's work plans in `docs/plans/` are in Spanish and stay out of the repository (`.gitignore`).

Identity: the logo is a cyan "L" with a double outline and a gold button sending out waves. Tagline: "Open-Source Control Deck". Palette: navy background `#0d1b2a`, cyan `#22d3ee`, gold `#fbbf24`. "Shard" is still the name of the panels.

## 2. Architecture

```
Tablet (browser)                           PC (Electron app)
┌──────────────────────┐   HTTP (shards)   ┌─────────────────────────────┐
│ viewer/index.html    │◀─────────────────▶│ server.js (Express)         │
│  ├ shard menu        │                   │  ├ serves /viewer           │
│  ├ iframe of the     │   WebSocket /ws   │  ├ serves /s/<session>/:id/*│
│  │  open shard       │──────────────────▶│  └ WebSocket: auth + keys   │
│  ├ floating button   │                   │        │ checks permissions │
│  └ postMessage bridge│                   │        ▼                    │
└──────────────────────┘                   │ keys.js → nut-js → keyboard │
                                           └─────────────────────────────┘
```

Key points:

- **The tablet runs nothing.** It only renders HTML and forwards taps.
- **Shards never talk to the PC.** They live in an isolated iframe and can only send a `postMessage` to the viewer.
- **The viewer forwards over WebSocket** to the agent, saying which shard the action comes from.
- **The agent validates everything.** Even if the viewer or the shard is compromised, the PC only types keys declared in that shard's manifest.
- **The agent checks the foreground app** when the shard is limited to certain apps. If it doesn't match, it blocks the action and tells the tablet.
- **The menu and the floating button belong to the viewer**, not the shard. No shard can remove, cover or change them.

## 3. Project structure

```
libreshard/
├── package.json          dependencies, scripts and electron-builder config
├── main.js               Electron main process (config, desktop window, IPC, installs, quitting safely)
├── server.js             HTTP + WebSocket server, key validation and typing
├── shard-store.js        shard registry: loading, approvals, enable/disable, install/uninstall, hot reload
├── installer.js          prepares a shard from a folder or a .zip/.libreshard for the review screen
├── shard-settings.js     per-shard settings: schema validation, saved values, labels per language
├── actions.js            named actions: manifest validation, defaults per system and desktop, the user's keys
├── hotkeys.js            Windows: whether another program already took a shortcut (RegisterHotKey), via koffi
├── pairing.js            pairing codes, paired devices (token hashes) and the attempt limiter
├── manifest.js           shard manifest validation and key risk classification
├── net.js                allowed Host headers and private-network checks
├── mdns.js               the fixed network name: answers libreshard.local over mDNS
├── keys.js               turns "ctrl+shift+m" into nut-js keys, plus the layout's modifiers for digits and symbols
├── layout.js             Windows: which modifiers (Shift, AltGr) the active keyboard layout needs to type a character, via koffi
├── log.js                the log on disk (<userData>/logs/), rotated, with no personal data
├── diagnostics.js        the text "Copy diagnostics" and "Report a bug" put on the clipboard
├── updates.js            the daily check for a new version (GitHub's latest release), and version comparison
├── linux-session.js      Linux: watches the session manager over D-Bus to quit before the session ends
├── backup.js             backups: one zip with settings, app rules, shard states and installed shards
├── zip.js                writing zips (backups, exported shards) and listing a folder's files
├── download.js           downloading a shard from an https address (public servers only)
├── links.js              libreshard:// links: parsing "install?url=…" and "install?gallery=…"
├── gallery.js            the gallery's index (libreshard.com/gallery/index.json): checking entries, matching files and installed shards
├── moved.js              shards that left the app for the gallery, and whom the one-time notice offers them to
├── panel-format.js       panels made with the editor: panel.json validation and the shard folder built from it
├── streamdeck.js         Stream Deck profiles (.streamDeckProfile) read into a panel
├── streamdeck-keys.js    a Stream Deck hotkey (Qt, Windows and macOS key codes) as a LibreShard combo
├── focus/                foreground app detection
│   ├── index.js          createFocus(): picks a provider; check(), active(), openApps()
│   ├── apps.js           app entries ({ exe } / { match }), normalizeApp, appMatches, appLabel
│   ├── active-win.js     provider: program and executable via active-win@8 (Windows, macOS, Linux if installed)
│   ├── linux-x11.js      provider: Linux/X11 through xprop, when active-win didn't install
│   ├── title.js          fallback provider: window title via nut-js
│   └── elevation.js      Windows: whether the app in front runs above LibreShard (as administrator), via koffi
├── desktop/              the PC window: index.html, app.js, style.css and preload.js (the only bridge);
│                         panel-preload.js and monitor.svg for the local panel; the panel editor
│                         (editor.html/.js/.css, editor-preload.js, keycodes.js, panel-preview.*);
│                         panel-template/ (generated): the files every editor panel shares
├── i18n/                 UI strings: index.js (pickLocale, strings, translator), en/es/fr/pt.json, README.md (rules, glossary)
├── brand/
│   ├── render-icons.js   generates the PNGs and logo-full.svg from the mark (npm run icons)
│   └── logo-full.svg     mark + name, for the README (generated)
├── build/
│   ├── icon.png          app icon for electron-builder (generated)
│   ├── linux/            .deb post-install/post-remove scripts (AppArmor profile)
│   └── windows/installer.nsh  NSIS additions: optional firewall rule, file type cleanup on uninstall
├── .github/workflows/    ci.yml (tests on 3 OSes, Linux injection, DCO), release.yml (tag v* → draft release) and website.yml (a release becomes "Latest" → rebuild libreshard.com)
├── .github/ISSUE_TEMPLATE/  bug_report.yml (the form "Report a bug" opens) and config.yml (security reports go private)
├── LICENSE, NOTICE       Apache-2.0; LICENSES/MIT-0.txt for shard-base/ and docs/shard-template/
├── README*.md, SECURITY.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md, CHANGELOG.md, TRADEMARKS.md   public docs
├── viewer/
│   ├── index.html        tablet viewer markup and styles (pairing, menu, full-screen shard, floating button)
│   ├── app.js            the viewer's script (kept out of the HTML so the CSP can forbid inline scripts)
│   ├── shard-api.js      script the server injects into every shard
│   ├── manifest.webmanifest  name and icons when the viewer is added to the home screen
│   └── brand/            logo-mark.svg (single source of the mark) and generated PNG icons
├── shards/               shards bundled with the app (see "Bundled shards" in section 5)
│   ├── desarrollo/  discord-basico/  escritorio/
│   └── multimedia/  teclado-numerico/  videollamadas/
├── shard-base/           shared look of the bundled shards: base.css, icons.js (own icon set), libreshard.js;
│                         and of editor panels: panel.js (draws panel.json), panel.css, panel.html,
│                         themes.js (the built-in panel themes)
├── tools/
│   └── build-shard-base.js   copies libreshard.css/libreshard.js into every bundled shard and writes
│                             desktop/panel-template/ (npm run shards:base)
├── docs/shards.md        the guide for shard authors (public; keep it in step with section 5)
├── docs/ai-assistant.md  making a shard with an AI assistant: what to give it, a prompt, the key check (public)
├── docs/selling-shards.md selling a shard: no DRM and why, a personal-use license, packaging, shops, paid gallery entries (public)
├── docs/shard-template/  minimal shard for authors (manifest, index.html, README, base copies)
├── docs/images/          README screenshots
├── test/                 node:test suite (npm test)
│   └── linux/            Docker check under Xvfb: suite + real key injection and detection (npm run test:linux)
└── docs/plans/           local work plans in Spanish (not in the repository)
```

Dependencies in `package.json`: `express`, `ws`, `qrcode`, `yauzl` (reads shard zips), `@nut-tree-fork/nut-js` (production) and `electron` (45), `electron-builder` (26) (development). Optional: `active-win@8` (recognizes the program and its executable; installed by default, see section 8) and `koffi@3` (calls Windows APIs for `focus/elevation.js` and `layout.js`; MIT, prebuilt binary in a per-platform package such as `@koromix/koffi-win32-x64`, so its install script is denied in `allowScripts`; unpacked from the `.asar` like active-win). Every version is exact (`.npmrc` has `save-exact=true`).

Licensing: the project is Apache-2.0 (except `CODE_OF_CONDUCT.md`, the Contributor Covenant 3.0 text, under CC BY-SA 4.0). `shard-base/` and `docs/shard-template/` (and the `libreshard.css`/`libreshard.js` copies in each shard) are MIT-0, so shard authors can copy them freely; their source files carry `SPDX-License-Identifier: MIT-0`. The name and logo are covered by `TRADEMARKS.md`, not by the license. Contributions are inbound=outbound plus a DCO sign-off (`git commit -s`), checked by CI on pull requests.

### What each file does

**main.js**
- Only one instance runs (`requestSingleInstanceLock`). Opening the app again focuses the existing window and hands over any `.libreshard`/`.zip` it was opened with (`second-instance`; `open-file` on macOS; `process.argv` on the first launch).
- The running instance starts the log right away (`startLog()`, `<userData>/logs/libreshard.log`, also printed to the terminal in development) and records what would otherwise only reach a console: uncaught exceptions (`uncaughtExceptionMonitor`, so the app still ends as before), unhandled rejections (Electron only warns about them), renderers and child processes that die, and an unresponsive window. The log goes to `Devices`, the `ShardStore`, the server and `focus.setLog()`; `main.js` itself logs the start (version, system, Electron, detection provider, port), settings changes, device removals, shard installs, approvals, enabling and uninstalls, and quitting.
- `SETTINGS` defines the settings in `<userData>/config.json`, with defaults and validation: `port` (7878), `allowPublicNetworks` (false), `confirmDevices` (false), `allowAppsFromTablet` (true), `language` (`auto`), `panelAlwaysOnTop` (true), `panelAutoSwitch` (false), `panelBounds` (null; `internal`: saved by the app, refused from `settings:set`) and `pcId` (internal: 32 random hex characters made on the first start, passed to `startServer` so tablets can tell this PC from another LibreShard at the same address; internal values stay out of backups and diagnostics, so another PC never inherits it). `loadConfig()` fills in missing or invalid values.
- Creates the `Devices` store (`devices.json`), the `Pairing` codes and the `ShardStore` (bundled `shards/` first, then `<userData>/shards`, with `shards-state.json`, `app-rules.json`, `<userData>/panel-originals` and `watch: true`), and starts the server with them. If the port is taken (`EADDRINUSE`) it shows a dialog and quits.
- `confirmPairing`: when `confirmDevices` is on, a native dialog over the window asks before a new device gets its token. It gets the server's `signal`, which closes the dialog (as a rejection) once the answer can't count anymore.
- `buildState()` gathers everything the desktop window shows (pairing code and QRs, devices, shards with `classifyKeys`, rejected shards, settings, pause, alert, strings for the language) and `push()` sends it on every change (store, devices, pairing, settings).
- **IPC**: `handle(channel, fn)` only accepts calls from the window's own page (`e.sender` and `senderFrame.url` must match `desktop/index.html`; on Windows the URL is compared ignoring case, since Chromium writes the drive letter in capitals), validates every argument and returns `{ ok: false, errors }` instead of throwing. Channels: `state:get`, `app:pause`, `panel:open`, `app:open-path`, `app:restart`, `settings:set`, `device:rename`, `device:remove`, `install:pick`, `install:path`, `install:confirm`, `install:cancel`, `shard:approve`, `shard:enable`, `shard:open`, `shard:uninstall`, `shard:set-apps`, `shard:reset-apps`, `apps:open` (open programs with icons, never LibreShard itself) and `apps:detect` (the program in front; refuses LibreShard itself). Program icons come from `app.getFileIcon()`, cached per path. Removing a device and uninstalling a shard ask for confirmation in a native dialog.
- **Installs**: `prepareInstall()` runs `installer.prepare()` and keeps the result under a random id until the page confirms (`install:confirm` → `store.install()`) or cancels; either way the temporary folder is removed.
- `lanInterfaces()` lists the non-internal IPv4 interfaces. It drops virtual adapters by name (regex `VIRTUAL`: Hyper-V, WSL, VirtualBox, VMware, Docker…) and marks VPNs that match the `VPN` regex (Tailscale, ZeroTier, Hamachi, WireGuard…). VPNs are sorted last. QR images are cached per pairing token.
- The window loads `desktop/index.html` with `contextIsolation`, `sandbox` and `desktop/preload.js`; `will-navigate` and new windows are blocked.
- **Local panel ("This PC")**, for a touch screen on the PC: `openPanel()` opens the viewer (`http://localhost:<port>/?embedded=1`) in its own `BrowserWindow` with `focusable: false` (`WS_EX_NOACTIVATE` on Windows; `type: 'panel'` on macOS), so tapping it never takes the focus from the app in front. Each opening creates the single `local` device again (`devices.add(…, { local: true })`; old tokens can't be recovered) and hands its token once to `desktop/panel-preload.js` through the synchronous `panel:token` IPC, which only answers the panel's own page; the preload writes it to `localStorage` before the viewer runs. On Linux it also exposes `window.libreshardPanel` (`gesture(kind, phase)` and `close()`, see below); elsewhere it exposes nothing. Session `persist:panel`, sandboxed, navigation limited to the viewer's origin, new windows denied, permissions denied except `fullscreen`. Its title stays "LibreShard · Esta PC", its bounds are saved (debounced) to `panelBounds` and reused if they still fall on a screen, `panelAlwaysOnTop` applies live, always with the `pop-up-menu` level (`PANEL_TOP_LEVEL`) and after the window exists: on Windows a window that never activates ignores the `alwaysOnTop` option and Electron's default `floating` level (checked with a game in front), and `setFocusable()` drops it, so the Windows frame trick applies it again after each switch. Closing the main window for real destroys it.
- **The panel on Linux:** Electron makes a `focusable: false` window override-redirect there. The window manager never focuses it (on GNOME every managed window type, `toolbar`, `dock`, `utility`, `splash` or `setFocusable(false)` at runtime, took the focus on a click), but it also has no frame, can't be moved, resized or closed by the desktop, stays on top of everything on every workspace, and can't go full screen. So the viewer draws its own bar (`body.panel-bar`): dragging it or the corner grip sends `panel:gesture` (`move`/`resize`, `start`/`update`/`end`), and `main.js` moves or resizes the window from the real cursor position (`screen.getCursorScreenPoint()`), never from page coordinates; the × sends `panel:close`. Both channels only answer the panel's own page. Full screen is done by hand: on `enter-html-full-screen` the panel covers the display (after a 1 px nudge, since Electron already believes the window is at the corner) and on `leave-html-full-screen` it gets back the windowed bounds tracked beforehand. `panelAlwaysOnTop` is hidden in Ajustes there (`state.platform`). Checked on Ubuntu 24.04 with GNOME (Xorg) and XFCE.
- **Moving the panel on Windows:** a window that never activates can't be moved or resized with the mouse (a finger on the title bar can). A 50 ms timer makes the panel focusable (and keeps `setSkipTaskbar(true)`) after the mouse has moved over the frame for two ticks with the window still; it goes back to `focusable: false` on `moved`/`resized`, on a `mouseMove` over the page, and when the pointer is inside the content. A finger jumps to the frame once and then rests or drags the window, and a touch on the shard doesn't move the pointer, so touch never makes it focusable. `setFocusable(false)` hands the focus back to the previous app.
- On `before-quit` it waits for `server.releaseAll()`, so no key a tablet is holding stays pressed after the app closes. `quitting` is set there, so a real quit is never turned into "hide".
- **Shard editor** ("panel" in the code): the UI calls what it makes shards ("New shard", "Shard editor", an "Editor" badge on the card); "panel" stays in code, files and ids (`panel.json`, `panel-…` ids, `panel-format.js`, the `panel` flag) and, for the user, only names This PC's touch window. `editor:open` (from the desktop page, with a panel's id to edit it) opens `desktop/editor.html` in its own window, one at a time (asking again focuses it), sandboxed, with no menu (so Alt reaches the key capture and there's no reload shortcut), `will-navigate` blocked and the canvas iframe kept on `panel-preview.html` (`will-frame-navigate`). Its channels go through `handleFor(() => editor, EDITOR_URL, …)`, so only that window's page may call them: `editor:init` (strings, platform, LibreShard's icons from `shard-base/icons.js`, limits, and the panel: a new one, or an installed panel's `panel.json` read through `validatePanel` with its images as `data:` URLs and any warnings), `editor:add-image` (a PNG from the editor, at most 288 px for an icon, 640 px for a button background (`use: "button"`) and 1920 px for the panel background (`use: "background"`): checked with `nativeImage`, shrunk if needed, encoded again with `toPNG()`, which keeps only the pixels, and written to the draft as `imageFile()`, 12 hex characters of its sha256), `editor:check` (the keys in use → `classifyKeys` and `keys.unavailable`, for live warnings), `editor:dirty`, `editor:save` and `editor:close`. `editor:init` also sends `imported` (the report and marks of a Stream Deck import, until the first save): the editor shows the summary over the warnings, marks buttons on the canvas (✕ no action while it still has none, ? to check) and treats the panel as unsaved from the start. Saving validates again; any warning is an error, because the editor's output never has one and saving would lose what was dropped. Each editor session has a draft folder (`<tmp>/libreshard-draft-*`, seeded with the installed panel's images, removed when the editor closes; any left by a crash are removed at the next start). Then `buildShard()` with the template files and the stored manifest details (author, apps, description), a temporary folder with only the images still in use copied from the draft, `store.install()` (which approves the keys: the user chose them on this PC) and `store.emit('files', id)`, so tablets showing it reload it. Logged as `panel-saved` (id, version, pages, buttons, `copyOf`; never texts). Every save installs with `source: { kind: 'editor' }`, so a panel saved here is the user's own from then on.
- **Someone else's panel is saved as a copy** (0.5.1). `isOwnPanel(store.sourceOf(id))` decides when the editor opens: a panel with source `editor`, or with none (installed before 0.5.1), is the user's and saves in place (same id, `nextVersion`). One from the gallery, a web address or a file (`gallery`, `url`, `file`) is never changed: `copyOfPanel()` gives the copy's meta (the name through `copyName()` with `editor.copyName`, "Name (copy)" within 60 characters; author, description, apps, license and url kept, so the license notice and a link to the original stay; no version) and `copiedFrom: { id, version }`, and `editing` gets `id: null` and `copy: { from, kind, name, original }`, where `original` is the panel.json bytes read when opening. `editor:init` sends `copyOf: { name, version, kind }`: the editor shows a notice above the warnings from the start ("came from a file, so your changes won't touch it…", why: the user learns it before changing anything, not after) and the button reads **Save as copy**. The first save builds a new shard (`panelId(name)`, 1.0.0) with the draft's images, installs it with source `editor`, then `store.setCopiedFrom(newId, from, original)` (a failure is only logged: the copy is saved) and clears `editing.copy`; the editor switches to the copy (`S.id`, the name the main process returns) and says "Saved as a new shard, “X (copy)”. “X” hasn't changed." From then on the copy saves in place. The original keeps its files, version, source, settings, favorite, position and gallery updates. In the PC window, the card of someone else's panel says **Edit a copy** (with a tooltip), and a copy's card says "copy of Name 1.2.0" (`copyOf` in the state, with the original's name while it's installed).
- Closing with unsaved changes asks in a native dialog, except when the app is quitting. Closing the main window for real destroys the editor too.
- **Tray:** a `Tray` with Open / Open this PC's panel / Pause or Resume / Quit (labels follow the language). With `closeToTray` on (default), closing the window hides it and the server keeps running; the first time, a notification says so. Without a tray (some Linux desktops), closing quits as before. `--hidden` starts with only the tray icon.
- **Open at login** (`openAtLogin`, off by default): `app.setLoginItemSettings` on Windows and macOS (with `--hidden`; in development the entry is named `electron.app.Electron` and points at the project's Electron), and `~/.config/autostart/libreshard.desktop` on Linux (using `$APPIMAGE` when running from an AppImage).
- Extra IPC: `shard:settings`, `shard:reset-settings`, `shard:favorite`, `shard:move`, `install:pick-dev` (folder dialog for development mode), and `install:path` accepts `{ link: true }`. A candidate with `link` is confirmed with `store.link()` instead of `store.install()`.
- **Support:** "Support LibreShard" in About opens `LINKS.donate` (libreshard.com/support/, `/es/` in Spanish), a website page with Ko-fi and GitHub Sponsors; `.github/FUNDING.yml` gives the repository's Sponsor button. A one-time notice (the `#support` banner, desktop window only, never with the update banner or the moved shards one): the server calls `onShardOpened(id)` when a tablet opens a known shard, `countShardDay()` counts distinct days in the internal setting `support` (`{ days, lastDay, done }`, never sent anywhere), and `supportAskDue()` shows it after 5 such days and 14 days since the first paired device (`createdAt`). Either answer calls `support:done`, and it never comes back. Logged as `support-notice` (answer).
- **About** (end of Ajustes): `app:open-link(kind)` opens one of `LINKS` (website, source, security, license, download, aiGuide, donate, translation) with `shell.openExternal`; the ones in `LOCALIZED_LINKS` (aiGuide) open the website's `/es/` page when the app is in Spanish; the page names a destination and never passes a URL. `app:open-path` also takes `logs` (the log's folder) and `licenses` (Electron's `LICENSES.chromium.html` next to the packaged executable, on Windows and Linux; `state.thirdPartyLicenses` says whether it exists). `app:copy-diagnostics` puts `diagnostics()` on the clipboard. `app:report-bug` does the same and opens the `bug_report.yml` issue form with `version` and `os` (`systemLabel()`) in the address; the diagnostics never go in the address: they would be cut, and the user must see them before sending.
- `state.settings` carries every setting the Ajustes tab shows, `closeToTray`, `openAtLogin` and `panelAlwaysOnTop` included (without them their switches always looked off).

**desktop/** (the PC window; plain JS, no dependencies)
- `preload.js` exposes `window.libreshard` (one function per IPC channel, plus `onState`, `onReview` and `pathForFile` through `webUtils` for dropped files). The page has no Node access.
- `app.js` renders four tabs from the state: **Conectar** (while `mdns.js` answers, the "Dirección fija" QR for `http://libreshard.local:<port>` (`pairing.fixedQr`) and the "Esta PC" card with `monitor.svg` that opens the local panel, then "Por IP" with one QR per network for tablets that can't open `.local` or come over a VPN; without the name, the IP QRs and "Esta PC" as before; code with countdown, and where to type it by hand), **Dispositivos** (rename, unpair, confirm-new-devices switch; the local device carries the "Panel de esta PC" badge), **Shards** (install from zip/folder or by dropping, review, approve, enable/disable, open folder, uninstall, rejected shards with their errors) and **Ajustes** (language, port, confirm devices, public networks, panel always on top, folders, and **About**: version, license, links, "Report a bug", "Copy diagnostics", "Open logs folder"). A pause button sits in the header.
- The **apps editor** ("Apps" on each shard card) chooses between "In any app" and "Only in these apps". Apps are added by picking an open program (with its icon), with "Detect app" (a 5 s countdown, then the program in front), or by typing a text rule. "Restore suggestions" removes the user's rule.
- **Shard settings** ("Settings" on cards whose manifest declares them): a form built from the schema (switch, select, number, color, text), labels in the app's language; "Default values" resets them.
- **Actions** ("Actions" on cards whose manifest declares them; the card counts them and badges those with no key): one row per action, grouped by `group` in `<details>` (open with up to 40 actions or while searching), a search box and a filter (all, unassigned, changed) past 20. Each row: the key chip, **Change** (captures the next combo, like the editor), **Choose…** (modifiers plus a key list, for keys the keyboard lacks), **Remove key** and **Use the default**. Under it, warnings: another action of this shard on the same key (`conflicts()` in main), a system shortcut (`classifyKeys`) and, on Windows, a key another program took (`actions:taken` → `hotkeys.js`). Pending defaults show one notice at the top with **Review and approve**. IPC: `shard:set-action` (logged as `action-key` with `custom`, never the key), `shard:reset-actions`, `actions:taken`.
- **Menu order and favorites:** the Shards tab lists shards in the tablet's menu order; each card has a star (favorite) and ↑/↓. Tablets refresh their menu at once (`shards-changed`).
- **Load in development…** picks a folder and shows the review with the link wording; linked shards carry the "In development" badge.
- **New panel** (the Shards tab's main button) and **Edit** (on cards with `panel: true`, which carry the "Editor" badge) open the panel editor. On someone else's panel (`ownPanel: false`) the button reads **Edit a copy**; a copy's card adds "copy of Name 1.2.0" (`copyOf`).

**desktop/editor*** (the panel editor's window; plain JS, no dependencies)
- `editor-preload.js` exposes `window.libreshardEditor` (`init`, `check`, `setDirty`, `save`, `close`) and nothing else.
- `editor.js` owns the panel being edited: top bar (name, icon, grid size 1–24, preview size, undo/redo, save, close), pages on the left (add, rename, reorder, delete; page tabs on the tablet on or off) and, below them, the shard's categories (manifest `tags`: one checkbox per tag in `init.tags`, the rest disabled once `init.maxTags` are on; part of the undo history and sent with `save` as `meta.tags`, which `editor:save` cleans with `cleanTags` before `buildShard`), the canvas in the middle and the selected button's properties on the right (what it does, keys, repeat interval, the page it opens, text, icon (none, LibreShard's, an emoji or an image), colors, text position and size, the second state of a toggle, size in cells; duplicate and delete). Every change is one undo step (typing in one field is one step), up to 200. Keyboard: Ctrl+Z/Ctrl+Y, Ctrl+S, Ctrl+D, Delete, Escape and the arrows to move the selected button. Buttons that still need a key or a page are marked and block saving. Below the canvas: those buttons, the install review's risk warnings, keys this PC can't press, buttons under 48 px at the preview size, and parts of a loaded panel that were invalid.
- **Look tab** (next to "Button" on the right): the themes with a thumbnail each (choosing one clears the panel's own settings; Undo brings them back), then the background (the theme's, a color, a gradient, or an image up to 1920 px with 0–80 % darkening), the buttons (corners, border and its color, fill, color, pressed color, shadow, images with a margin or to the edge), the page tabs (corners, fill, and background, text and border colors for the other pages and for the selected one), spacing and text (color, size, font). It shows the resolved values and writes only what the user changes into `style`; "Back to the theme" drops those. A warning (here and under the canvas) shows when the text and the buttons, or the background when buttons have no fill, fall under 4.5:1.
- **Images:** "Image" opens a file input; the editor decodes the file itself (`createImageBitmap`, so Chromium's sandboxed decoders read PNG, JPEG, WebP and a GIF's first frame; 20 MB at most), shrinks it to 288 px (640 px for a button background) on an `OffscreenCanvas` and sends the PNG to `editor:add-image`. The main process never decodes the user's original file.
- **The canvas** is an iframe with `panel-preview.html`, which draws the panel with the tablet's own files (`panel-template/`: `libreshard.css`, `libreshard.js`, `panel.js` through `LibrePanel.render`) at the device's size (tablet 1280×800 or 800×1280, phone 390×844), scaled to fit. `panel-preview.js` adds the empty cells, the selection, a resize handle, the "!" marks and the floating button's corner, and turns pointer input into messages (`select`, `create`, `move`, `resize`, `page`, plus `small` and forwarded shortcuts); `editor.js` changes the panel and sends it back (`render`). Its listeners run in the capture phase, so the panel's own handlers (toggles, page buttons, held keys) never react, and there's no Shard API, so nothing is ever pressed. Both sides check `e.source` (file pages have a null origin).
- **Keys** (`keycodes.js`, also loaded by the tests): a combo is modifiers and then up to 6 keys, pressed in that order and released the other way round (`alt+numpad1+numpad6+numpad4`, a Windows Alt code, types ñ; checked 2026-11-14 with the server's own down/up order), at most 64 characters (the server's field limit; `validatePanel` enforces it too). "Capture" collects everything pressed until every key is up: the modifiers, then the other keys in the order they went down, without repeats; a modifier alone counts too. A modifier whose release the system swallows (Win) ends the capture once its flag is gone. "Choose…" offers modifier checkboxes and a select per key plus an empty one to add another, every key `keys.js` knows, in groups. A captured key becomes the name nut-js will press back the same way. On Windows and Linux libnut presses letters and symbols by character: it asks the system which key types that character on the current layout (`VkKeyScan`, the X keysym). So the name is the character the key types without modifiers on the current layout, from `navigator.keyboard.getLayoutMap()` (asked again at each capture, since the user may switch layouts); characters `keys.js` has no name for (ñ, ´, + on a Spanish layout) are refused with a message. On macOS it comes from the physical key (`e.code`). Function, numpad, navigation and media keys come from `e.code` everywhere. Checked on Windows with Spanish (Mexico): a first version that used the virtual-key code turned ñ into `grave`, which libnut then pressed as the key that types ` there (the } key).
- The review dialog shows a shard's keys (system combos in red, new or unapproved ones in gold), its apps, warnings from `classifyKeys` and, for updates, the version and key changes.
- Everything is built with `h()`/`fill()` and `textContent`; nothing from manifests or devices goes through `innerHTML`. The page CSP is `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:` (no inline styles either).
- UI text comes from `state.strings` through `t()`.

**shard-store.js**
- `ShardStore({ dirs: [{ dir, bundled }], installDir, stateFile, rulesFile, originalsDir, appVersion, watch })` loads and validates every shard (first id wins), and emits `change` on every reload.
- Each entry has `manifest`, `root`, `realRoot`, `bundled`, `linked` (the folder is a symlink/junction), `enabled`, `allowed` (manifest keys ∩ approved keys), `pendingKeys` and `apps`.
- **Approvals** live in `shards-state.json` (`{ id: { approved: [...], disabled: true } }`). Bundled shards are approved as they are. A user shard (copied by hand or linked) starts with no approved keys; keys added to a manifest later stay blocked until `approve(id)`.
- **Menu order:** `all()` (and so the PC list and the tablet menu) sorts favorites first, then by the saved `position`, then by name. `setFavorite(id, on)` and `move(id, ±1)` (within the favorites group or the rest, never across) save `favorite` / `position` in `shards-state.json`.
- `get(id)` only returns enabled shards; `publicList()` is what the tablet gets (with `pending` when keys await approval, `favorite`, and `tags`, an empty list when the manifest has none).
- `install(sourceDir, manifest, { source })` copies to `installDir/<id>` (skipping links), approves the reviewed keys and replaces an installed copy, keeping its state (favorite, position, disabled, settings, source, copiedFrom). It refuses bundled ids, linked shards and ids installed somewhere else. `source` must pass `cleanSource` (an invalid one throws); without it the previous one stays.
- **Where a shard came from** (`shards-state.json`, per id):
  - `source`: `{ kind: 'editor' }` (saved by the panel editor on this PC), `{ kind: 'file' }` (installed from a `.libreshard`/`.zip`, a folder, a dropped file or a file opened with the app), `{ kind: 'url', host }` or `{ kind: 'gallery', id }`. Bundled shards, development links and shards installed before 0.5.1 have none. `sourceOf(id)` returns it through `cleanSource()`, which trusts only those shapes (extra fields dropped): the file can be edited by hand.
  - `copiedFrom`: `{ id, version }` (version a string of up to 20 characters, or null when the original's manifest had none), on a copy of someone else's panel: the shard and version it was made from. Read through `copiedFromOf(id)` / `cleanCopiedFrom()`.
  - The original's `panel.json`, exactly as it was when the copy was made, in `<originalsDir>/<copy id>.json` (`originalFile(id)`; at most 2 MB). It lives outside the shard folders because those are served to the tablets. `setCopiedFrom(id, copiedFrom, original)` writes both. Nothing reads them yet: they're for a future review of what changed when the original gets a new version (from the version the copy came from to the new one).
  - `restoreOrigin(id, { source, copiedFrom }, original)` puts them back for a shard installed from a backup (copiedFrom only together with its original panel.json).
- `uninstall(id)` removes a user shard, its state and, for a copy, its original panel.json. A linked shard only loses its link (`removeShardFolder` never follows links, and `fs.rmSync` doesn't follow links inside a copied shard either).
- **App rules** (`app-rules.json`): `{ id: { mode: 'any' } | { mode: 'only', apps: [entries] } }`. Entries expose `apps` (effective entries), `customApps` (the user has a rule) and `suggestedApps` (the manifest's). `setRule(id, rule)`, `resetRule(id)` and `addApp(id, { exe, name })` write the file through `writeRules()`, which keeps every other rule and refuses to overwrite a file with invalid JSON.
- **Settings:** `entry.settings` holds every declared setting with a valid value (saved in `shards-state.json` under `settings`, else the default). `setSettings(id, values)` checks each value against the manifest and emits `settings` (id, values); `resetSettings(id)` goes back to the defaults.
- **Actions** (0.7.0, `actions.js`): options `bindingsFile` (`<userData>/action-bindings.json`) and `system` (`currentSystem()`: `{ os, desktop }`, the desktop from `XDG_CURRENT_DESKTOP`). `resolveActionsOf(e)` gives each entry `actions` (per action its `default` on this system, `binding` `{ keys }` or null, `custom`, `pending`), `actionMap` and `pendingActions`. A default key works once approved: `shards-state.json` keeps `approvedActions: { actionId: combo }`, the default that was approved, so a new version that changes it is pending again; `approve()`, `install()` and `link()` set it, and bundled shards are approved as they are. A key the user picked needs no approval. `setBinding(id, actionId, { keys } | { none: true } | null)` (null: back to the default) re-reads the file, saves it atomically and emits `actions` (id, `publicActions()`: `{ actionId: { keys } | null }`, null when unassigned or pending); `resetBindings(id)`, `bindingsOf(id)`, `allBindings()` and `restoreBindings(id, saved)` (backups: only actions the shard still has). `publicList()` adds `actions` and counts pending actions in `pending`.
- **Development links:** `link(sourceDir, manifest)` puts a folder in the user's shard folder as a junction (Windows) or symlink, and approves the reviewed keys. `watchLinked()` watches each linked shard's real folder: a `manifest.json` change reloads the store (new keys stay pending), any other change emits `files` (id).
- `watch()` reloads (debounced) when the user's shard folder changes, re-applies `app-rules.json` when it changes, and watches linked shards.

**installer.js**
- `prepare(source, { appVersion, existing })`: a folder, or a `.zip`/`.libreshard` extracted with `extractZip()` into a temporary folder. Returns `{ ok, root, manifest, risk, size, update, cleanup }` or `{ ok: false, errors }`.
- `extractZip()` refuses entries with absolute paths, drive letters or `..`, skips symlinks, and stops at 50 MB of real decompressed data or 2000 files. A failed extraction removes its folder.
- The manifest may be at the root or inside a single top-level folder. `existing` (the installed entry, or a lookup by id) adds the version and key differences, and refuses bundled or linked ids.

**i18n/**
- `pickLocale(preference, systemLocale)`: the user's choice, else the system language (its base: `pt-PT` and `pt-BR` both get `pt`, which is Brazilian Portuguese) if there's a file for it, else English. `strings(locale)` fills gaps with English; `translator(locale)` returns `t(key, vars)`. `languages` lists the files, `machine` the ones translated by AI (`fr`, `pt`).
- `es.json` and `en.json` must have the same keys and placeholders. The other languages may miss texts (they show in English), but may not have keys English lacks, empty texts or different `{placeholders}`. `test/i18n.test.js` checks all that, warns (`t.diagnostic`, visible with `--test-reporter=spec`) about missing texts and texts over 1.5 times the English length, and checks that every `t('…')`, `data-i18n` and `data-i18n-aria` in `main.js`, `desktop/` and `viewer/` exists. `settings.language.<code>` is each language's name in that language, the same in every file.
- The language select in Settings lists `auto` plus `state.languages`. When the window's locale is in `machine` (`state.machineTranslated`), it says the language was translated by AI and nobody has reviewed it yet, with **Suggest a fix** (`LINKS.translation`, the `translation.yml` issue form). `i18n/README.md` has the rules (placeholders, length, *vous*/*você*, French non-breaking spaces before `: ; ? !` and « » quotes, “ ” in Portuguese) and the glossary every translation follows.
- Viewer strings are the `viewer.*` keys, plus the `gallery.tag.*` category names its menu shares with the gallery. The server serves them at `GET /api/strings?lang=<navigator.language>`: the PC's chosen language wins, else the tablet's, else English.

**server.js**
- `startServer({ port, host, store, shardDirs, rulesFile, appVersion, keyboard, focus, devices, pairing, limiter, allowPublic, onAlert, confirmPairing })` returns a **promise** that resolves with the listening `http.Server`, or rejects if the port can't be used. Shards come from `store` (a `ShardStore`); without one, `shardDirs` are loaded as bundled shards. `keyboard` and `focus` can be injected (the tests use fakes); by default they are nut-js's `keyboard` and `./focus`, and nut-js is only loaded when no keyboard is injected. `devices`, `pairing` and `limiter` default to in-memory instances. The server object also gets `releaseAll()`, `setPaused(on)`, `isPaused()` and `store`.
- When the store changes it broadcasts `shards-changed` to every tablet; `setPaused()` broadcasts `paused`, releases held keys and ignores `press`/`down` (never `up`) while paused.
- Store events reach the tablets: `change` → `shards-changed`, `settings` → `{type:'settings', shard, values}`, `files` → `{type:'shard-files-changed', shard}`.
- **Live indicator:** each tablet reports the shard it has open (`{type:'open', shard|null}`). While any tablet has a shard limited to apps open, the server runs `focus.check` every `FOCUS_POLL_MS` (500 ms) and sends `{type:'focus', shard, ok, active, apps}` to each tablet **only when its state changes**. With no restricted shard open, nothing is polled.
- **Auto-switch:** the This PC panel (the `local` device) follows the PC's setting `panelAutoSwitch` instead (`autoSwitchLocal()`; its own `auto-switch` messages are ignored, and `server.autoSwitchChanged()` applies a change at once). A tablet turns it on with `{type:'auto-switch', on}` (off for every new connection; the viewer sends it once its shard list has loaded after each sign-in, when its setting is on). While any tablet has it on, the same poll also reads `focus.active()` and, **only when the app in front changes** for that tablet (by executable, or window title when there is none), picks the candidates: enabled shards without pending keys whose `apps` (user rules applied) match it, in `store.all()` order (favorites first). If the tablet's open shard is one of them nothing happens; otherwise it gets `{type:'switch', shard}` with the first. No candidate, an unknown app or LibreShard itself (`isSelf`) changes nothing, and shards without `apps` never open by themselves. Only the id is sent; the log records `auto-switch` with `on` when a device changes the option, never the switches.
- `allowAppsFromTablet` (boolean or function): a block then carries `canAllow` and the detected program's name, and the server remembers that program for 60 s. `{type:'allow-app', shard}` adds it with `store.addApp()` and answers `allowed`. The program always comes from the PC's own detection, never from the message.
- `confirmPairing({ name, ip, signal })` may return `true` (accept now) or a promise: the tablet gets `pending` and waits up to `confirmTimeoutMs` (60 s; the auth timeout doesn't apply meanwhile); a refusal or the timeout sends `pair-rejected` and closes with 4003. `signal` aborts as soon as the wait ends for any reason, the tablet disconnecting included, so the PC closes its question instead of leaving a dialog whose answer would do nothing.
- Every HTTP request must carry an allowed `Host` (`net.hostAllowed`: `localhost`, `127.0.0.1`, `[::1]`, `libreshard.local` (or `libreshard-2.local` … `-9`) or one of the PC's own addresses) and come from a private address (`net.isPrivateAddress`), unless `allowPublic`. Otherwise it gets a 403. All responses carry `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and the viewer's CSP (`default-src 'self'`, `script-src 'self'`, `connect-src 'self' ws://<host>`, plus the fixed address while there is one, so the viewer can check the tablet reaches it before moving; `frame-ancestors 'none'`…).
- `GET /api/strings`: the viewer's strings (see i18n). Option `language` (string or function) is the PC's setting. It also answers `shardLang` (the PC's chosen language, else the tablet's raw `?lang=` if it looks like a language tag, else `locale`: a shard may ship languages the app doesn't) and `platform` (`windows`, `linux`, `mac`; option `platform`, default from `process.platform`), which the viewer passes to shards, and `version` (option `appVersion`), the version that served the page.
- Before typing, `unavailableKeys(combo)` (default `keys.unavailable`, injectable for tests) is checked; missing keys get `{type:'error', code:'key-unavailable', keys}` instead of being pressed, for `up` too (they were never pressed).
- **Sessions:** the shard list and files are only for paired devices. Signing in on the WebSocket (`authOk`) gives the device a session token (128 random bits, hex, in `ok`/`paired`), the same for all its connections; it lives while one is open and `sessionGraceMs` (10 minutes) after the last closes, so a reconnecting tablet keeps it, and dies at once when the device is unpaired. Kept in memory: a PC restart means new tokens. Cookies can't do this (the shard iframe's origin is opaque).
- `GET /api/shards` (header `X-LibreShard-Session`, else 401): `store.publicList()`: enabled shards with `id`, `name`, `author`, `icon`, `description`, `tags`, `apps` (the effective apps; empty means no restriction), `pending` (keys awaiting approval), `settings` and `favorite`.
- `GET /s/:session/:id/*` (an unknown or expired session is 404): serves the shard's files with the shard CSP (which adds `frame-ancestors 'self'` and the fixed names `http://libreshard(-2…9).local:<port>`, since a viewer opened by name frames shards from the PC's IP). Paths with a segment starting with `.` (`..`, dotfiles) are refused, the path must stay inside the folder, and its **real path** must stay inside `realRoot`, so a link inside a shard can't expose other files while a shard folder that is itself a link (a development junction) still works. When serving `index.html` it appends `<script src="/shard-api.js">`.
- `GET /shard-api.js` and the static files in `viewer/` (dotfiles ignored).
- `POST /api/move` (header `X-LibreShard-Session`, else 401, checked before the body is read; JSON body up to 2 MB): a tablet that came in by IP asks to move to the fixed address (option `fixedUrl()`, `http://libreshard.local:<port>`; 409 while there's none, 403 for the local panel). The body's `carry` is the tablet's own `localStorage`, which the new address doesn't share: `cleanCarry` keeps string values only (at most 1000 keys, never `device-token`). The answer is `{ url: '<fixedUrl>/?move=<token>' }`: a one-time token (128 random bits) bound to the device, valid for `moveTtlMs` (60 s), when it's dropped with what it carried; a newer one replaces it, and unpairing the device drops it. A malformed or oversized body gets a bare 400/413.
- WebSocket on `/ws`: `verifyClient` requires an allowed `Host`, `Origin` equal to `http://<host>`, a private remote address and fewer than 32 connections. Messages are limited to 4 KB (`maxPayload`); an unauthenticated socket is closed after 10 s.
- Authentication: `{type:'auth', token}` is checked against `devices`; `{type:'pair', code|token, name}` consumes the current pairing code and creates a device. Only pairing attempts go through the `RateLimiter`; a wrong device token just closes the socket (tokens are 256 random bits, and limiting them would let an attacker lock real devices out). When the limiter's global threshold is crossed, `onAlert` is called. Removing a device (`devices.remove`) closes its sockets at once. A `local` device (the panel inside the app) is only accepted from a loopback address (`net.isLoopback`); from anywhere else its token closes the socket like an unknown one.
- Moving: `{type:'move', token}` redeems a token from `/api/move` (compared in constant time and used up once matched): `devices.renewToken()` gives **the same device** a new token, so the old address's one stops working, and the answer is `paired` with that token and the `carry`. An unknown, used or expired token closes the socket with 4001, without the rate limiter (like device tokens, it can't be guessed). `ok`/`paired` carry `fixedUrl` (or `null`) so the viewer knows whether to offer the move.
- Key messages: `shard` and `keys` must be strings of 1–64 characters. A token bucket allows 50 key messages per second per connection, but **`up` is never dropped**; more than 100 queued messages close the connection (1008). At most 10 combos can be held at once per connection.
- A key is typed only if it's in the shard's `allowed` set (declared **and** approved). App rules are resolved by the store (`resolveApps`: the user's rule in `app-rules.json`, otherwise the manifest's, otherwise none; `{ mode: 'any' }`, or a manifest list that is empty or has `"*"`, means no restriction).
- **Actions:** `press`/`down`/`up` may carry `action` (an id) instead of `keys`. The server looks up the key the user set on this PC (`entry.actionMap`); the tablet never says which. An unknown or pending action gets `denied` with `action`, an unassigned one `unbound`; then the same checks as keys (held limit, unavailable keys, LibreShard or an elevated app in front, apps). A held action is remembered as `shard\naction` with the keys it pressed, so its `up` releases those even if the user changed the key meanwhile, and is handled before the pause and shard checks like any `up`. Store `actions` events reach the tablets as `{type:'actions', shard, actions}`; auto-switch skips shards with pending actions too.
- Before running `press` or `down`, if `shard.apps` isn't empty, it calls `focus.check()`. If it doesn't match it replies `blocked` and doesn't touch the keyboard. `up` is never blocked.
- **Never into LibreShard itself (every device):** before `press`/`down` from any device, if `focus.active()` is LibreShard (option `isSelf`, default `focus/apps` `isSelfApp`: the executable equals `process.execPath`, so Electron in development), it replies `blocked` with `reason: 'self'` and types nothing. The keys would otherwise land in the app's own window (reload, developer tools…), and a tablet with Tab and Enter approved could answer one of its dialogs. A failed detection doesn't block for this reason.
- **Never into an app running as administrator (Windows):** next, with the same detection, if `isElevated(app)` (default `focus/elevation` `above`) is `true`, it replies `blocked` with `reason: 'elevated'` and `active` set to the app's name, and types nothing: Windows drops keys injected into a process at a higher integrity level (UIPI) and `SendInput` doesn't say so. Only a sure reading blocks; `null` (unknown) presses as usual. `up` is never checked. Every tap therefore asks for the app in front: about 0.3 ms on Windows (active-win) and 5 ms on Linux (`xprop`), with the 100 ms cache; `main.js` runs one detection at startup because the first one is slow (~400 ms on Windows).
- Each connection's messages are handled **in order** (one promise queue per socket). Without it, an `up` (which doesn't wait for `focus.check`) could run before its `down` on a quick tap and leave the key stuck.
- Every server-side WebSocket has an `error` listener: `ws` emits protocol errors (an oversized message, for example) there, and without one a single bad message would crash the app.

**pairing.js**
- `Pairing`: the current 6-digit code and QR token (16 random bytes). Both expire after 10 minutes or when used, rotate together, and emit `change`. `consume({ token } | { code })` compares in constant time.
- `Devices`: paired devices in a JSON file, `[{ id, name, tokenHash, createdAt, lastSeen, lastIp, local? }]`. `add(name, ip, { local })` returns the device's token once and stores only its SHA-256; `verify()` compares every stored hash in constant time; `rename()` and `remove()` emit `change` (and `removed`). There is at most one `local` device: adding one removes the previous. Public info carries `local` (boolean).
- `RateLimiter`: per IP, 5 failures block for 30 s, doubling on each new block up to 15 min; a success resets the IP. Globally, more than 20 failures in a minute pause pairing for everyone for a minute and report an alert once.
- `cleanName()`: device names are plain text, without control characters, at most 60 characters, "Dispositivo" if empty.

**manifest.js**
- `validateManifest(m, { appVersion })` returns `{ ok, errors, manifest }`. It checks the id, the types and lengths of the text fields, `license` and `url`, `apps`, that every key in `permissions.keys` parses (at most 300), and `minAppVersion` against the running version. The returned manifest keeps only known fields, with keys normalized and deduplicated.
- `classifyKeys(keys)` sorts keys for the future install review: `dangerous` (combos with `win`/`meta`/`cmd`, `alt+f4`, any ctrl+alt), `canType` (10 or more plain characters plus `enter`) and `warning` (both at once, for example `win+r` plus typing).

**net.js**
- `hostAllowed(host)` and `isPrivateAddress(ip)` (loopback, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10 for Tailscale, `::1`, fc00::/7, fe80::/10, and IPv4-mapped IPv6). The PC's addresses are cached for 5 seconds. `isLoopback(ip)`: 127/8, `::1` and their IPv4-mapped form.

**mdns.js**
- `createResponder({ interfaces, allowPublic, log, onChange })` answers mDNS A queries for `libreshard.local` with the PC's address on each network (`interfaces()`: `lanInterfaces()` without VPNs, with `netmask`). One UDP socket per network on port 5353 with `reuseAddr`, so it shares the port with the system's responder (Windows, avahi, mDNSResponder). `name()` is the name in use, or `null` while probing or with no network; `onChange` fires when it changes, and `buildState()` passes `http://<name>:<port>` as `pairing.fixedUrl`.
- **Why not `<pc-name>.local`:** Windows answers it, but only by multicast (id 0, to port 5353). Android 12+ asks with one-shot queries from another port and needs a unicast reply to that port with the same id (RFC 6762 §6.7), so it never resolves Windows names (checked 2026-12-13 on Android 13: the query reaches the PC, Windows' reply never reaches the tablet). This module replies by unicast to one-shot queries and to the QU bit, by multicast otherwise, and answers a one-shot AAAA question with no record so Chrome doesn't wait for IPv6.
- **Scope:** only A records for that one name, nothing else about the PC. A query is answered only on the socket whose subnet holds the sender, and only from a private address unless `allowPublic`. Packets are parsed with bounds checks (pointer loops, lengths, at most 16 questions and 64 records); anything malformed is dropped.
- **Conflicts:** before answering it asks for the name three times, 250 ms apart (QU). Another address answering for it, then or later, moves to `libreshard-2.local` … `libreshard-9.local` and probes again. Networks are rechecked every 30 s; one without multicast (`addMembership` fails) is skipped.

**keys.js**
- `normalize(combo)`: lowercase, no whitespace.
- `parse(combo)`: splits on `+` and maps each part to a nut-js `Key`. Throws `Unknown key: …` if the key doesn't exist.
- Besides the usual keys it knows `print` (`printscreen`) and `numlock`.
- `withLayout(keys, modifiersFor)`: the combo's keys with the modifiers the keyboard layout needs for each digit or symbol (`CHARS`: the keys libnut presses by the character they type on a US keyboard; letters, numpad and named keys are left alone), each inserted right before its key unless the combo already holds that modifier (either side). Without `modifiersFor`, the keys as they are.
- **Why:** on Windows libnut asks `VkKeyScan` which key types the character on the active layout and presses that key, but drops the Shift or AltGr the answer comes with. On Latin American (`0000080A`) `[` and `]` typed `{` and `}`, and `ctrl+equal` became Ctrl+0 (checked 2026-11-18 with a low-level keyboard hook and in Krita, whose brush size then didn't change; with the fix it does, and US is unchanged).
- `unavailable(combo)`: the keys this system can't press safely. Only ever non-empty on Linux, for F13–F24 missing from the X keymap (checked with `xmodmap -pke`, cached for a minute; without xmodmap they count as missing). Pressing such a key makes Xlib abort the whole process.

**layout.js**
- `modifiersFor(char)` → `['ctrl', 'alt', 'shift']` (any of them, AltGr being Ctrl + Alt) or `[]`: asks `VkKeyScanW` through koffi on Windows, from the same thread libnut asks it from, so the answer matches the key libnut presses. Elsewhere, for a character the layout has no key for, or if koffi is missing or a call fails, `[]` (pressed as before; the log gets one line, `layout-unavailable` or `layout-failed`). `createLayout({ platform, api })` takes a fake API in the tests. Linux (XTest by keysym) may have the same problem with symbols on other layouts; not checked yet.
- The server applies it to every combo (`keysOf`) only with the real keyboard; tests with a fake keyboard get none unless they pass `layoutModifiers`. A held combo (`down`) keeps the exact keys it pressed (`c.held` is combo → keys), so its `up`, a dropped connection, `releaseAll` and pausing release those even if the layout changed meanwhile.

**log.js**
- `createLog({ file })`: `info`/`warn`/`error(event, details)` append one line (`time LEVEL event key=value…`, an `Error` adds its stack below), synchronously so the last lines before a crash are on disk. Rotates at 1 MB, keeping `.1` and `.2`. A failed write never throws (reported once on the console). `tail(n)` returns the last lines, for diagnostics.
- **What never goes in:** keys pressed, window titles, device names, IP addresses or the app in front. Callers log ids (`shortId()` keeps 6 characters of a device id) and reasons. As a safety net the user's home folder becomes `~` in every value and stack.
- `nullLog` is the default everywhere (tests, tools). `once(log)` logs each distinct error a single time, for errors that would repeat on every tap or poll (the foreground app detection, the live indicator).

**hotkeys.js**
- `createHotkeys({ platform, api, log }).check(combos)` → `{ combo: true | false | null }`: on Windows it tries `RegisterHotKey` (with `MOD_NOREPEAT`, id `0xbfff`) and frees it at once; a failure means another program registered it. Programs that hook the keyboard instead (games, some chat apps) aren't seen, so it only ever warns. Combos with several main keys or layout-dependent punctuation, other systems, and a missing koffi are `null`. Checked on 2026-12-19: Win+L, Win+D and Ctrl+Alt+Delete read taken.

**focus/elevation.js**
- `above(app)`: `true` when the app's process (`app.pid`, only given by the active-win provider) has a higher integrity level than LibreShard, `false` when it doesn't, `null` when unknown. It reads the level from the process token (`OpenProcess` with `PROCESS_QUERY_LIMITED_INFORMATION`, `OpenProcessToken`, `TokenIntegrityLevel`), which Windows allows from a normal process even for an elevated one. A process that denies access (anti-cheats, system services) is `null`, so it can never cause a false block. Checked on 2026-11-11: elevated Notepad and Valheim read high, the same apps started normally read medium. One reading takes about 4 µs; only LibreShard's own level is cached. `selfElevated()` says whether LibreShard runs as administrator (diagnostics, start line of the log).
- koffi is loaded lazily and only on Windows; if it's missing or a call fails, everything is `null` and the log gets one line. `createElevation({ platform, api })` takes a fake API in the tests.

**download.js**
- `downloadShard(url, { get, lookup, limits, tmp })` → `{ file, bytes, host, finalHost, cleanup }`, or a `DownloadError` with `code` (`badUrl`, `notHttps`, `privateAddress`, `tooManyRedirects`, `httpStatus` + `status`, `tooBig`, `timeout`, `network` + `reason`). Node's `https.get` with `safeLookup()`, which refuses a name if **any** address it resolves to isn't public (`net.isPublicAddress`: not loopback, private, link-local, CGNAT, "this network", multicast or reserved, IPv4-mapped IPv6 included), at connect time, so DNS can't switch after the check. Literal IPs are checked by `checkUrl()`. Redirects are followed by hand (5 at most, each checked again). 50 MB (the installer's limit, also checked while streaming) and 60 s. The file is `download.libreshard` in `<tmp>/libreshard-download-*`. No system proxy (Node's https, not Chromium's network stack).
- In `main.js`, `install:url` ("Install from URL…" in the Shards tab, a small form) downloads, then `prepareInstall(file, { origin: { kind: 'url', host } })` and removes the download. `host` is the one the user typed (the review says "Downloaded from github.com"); the log adds `from` when redirects ended elsewhere (a CDN). `store.install(dir, manifest, { source })` saves it in `shards-state.json` (`source`, read back through `sourceOf()`, which trusts only the shapes listed under shard-store.js); a reinstall without a source keeps the old one. Installing from a file or a folder (`install:pick`, `install:path`, `openShardFile`) passes `origin: { kind: 'file' }`; the review only mentions a web address or the gallery. The card shows "from github.com". Logged as `shard-downloaded` (host, from, bytes, ms) or `shard-download-failed` (host, error, status); never the path or query.

**links.js**
- `parseLink(value)` → `{ action: 'install', url }` for `libreshard://install?url=<https://…>` (or `libreshard:install?…`, any case), else null (4096 characters at most). `linkInArgs(argv)` finds the link in a command line.
- In `main.js`: the link arrives in `second-instance` and `process.argv` (Windows, Linux) or `open-url` (macOS), queued in `pendingLink` until the window loads. `openLink` asks first in a native dialog ("A web page wants to install a shard from <host>"), then `installFromUrl()` (the same as `install:url`) and sends `install:review` to the page. While that question is open, other links are ignored (a page can't stack dialogs). Logged as `link-opened` (host, accepted) or `link-ignored`.
- Registration: `protocols` in `package.json` (Info.plist on macOS, `MimeType=x-scheme-handler/libreshard` in the .deb's desktop file); on Windows the installed app calls `app.setAsDefaultProtocolClient('libreshard')` on start when it isn't the handler (per user, `HKCU\Software\Classes\libreshard`), and the uninstaller removes that key if it still points to its executable. The AppImage registers nothing, like `.libreshard` files.

**gallery.js**
- The gallery lives in the `libreshard/shards` repository (one reviewed entry per shard, `shards/<id>.json`; the file stays with its author, pinned by sha256 and size; CI checks entries against their files with this app's `installer.prepare`). libreshard.com builds `gallery/index.json` (`{ format: 1, shards: [entries] }`) from it (`INDEX_URL`).
- `cleanIndex(raw)` checks the index like a manifest: format 1 only (a newer one throws "newer"), each entry on its own (bad ones are left out, never the whole list), first id wins, sorted by name. An entry has `id`, `name`, `author`, `description` (160), `icon`, `version`, `minAppVersion`, `license` (required), `url`, `tags` (a closed list), `keys` (normalized), `apps`, and `download: { url, sha256, size }` or, for paid shards, `paid`, `price`, `buyUrl`. `matchesEntry(file, entry)`: size and sha256. `entryFor(entries, shard)`: the entry an installed shard corresponds to (installed from it, `source.gallery`, or same id **and** author). A shard with source `editor` (a copy of a gallery panel included) never corresponds to an entry: it is the user's own work, so it's never "up to date" or offered an update that would replace it. `annotate(entries, installed, appVersion)` adds `installed` (`same`: this entry's shard), `update` (the entry is newer) and `needsApp`.
- In `main.js`: `gallery:list` fetches the index with `download.downloadText` (same protections as shard downloads, 2 MB, 20 s) when the user opens the gallery, kept 10 minutes (`refresh` asks again), and returns it annotated with `risk` (`classifyKeys`). In development only, `LIBRESHARD_GALLERY_FILE` reads a local index instead. `gallery:install` refuses paid entries and ones that need a newer app, downloads the file, checks `matchesEntry`, runs `prepareInstall(file, { origin: { kind: 'gallery', id } })` and refuses a manifest whose id or version differs from the entry (`gallery.changed`). `gallery:open(id, 'page' | 'buy')` opens the entry's `url` or `buyUrl` from the index this process read. `libreshard://install?gallery=<id>` asks with the entry's name and author (from the index, not the link), then the same install. Logged as `gallery-fetched` (entries, ms), `gallery-failed`, `gallery-file-changed`, `gallery-install`.
- **New versions of installed shards:** `checkForUpdates` (daily, and "Check now") also calls `loadGallery(true)` when any shard isn't bundled or linked. `galleryStatus(e)` (in the state of each shard as `gallery`) compares with the last list read: `{ update, paid, needsApp }` when the matching entry (`entryFor`: same source, or same id and author) is newer, `{ listed }`, or `{ gone }` for a shard installed from the gallery that's no longer in it; null before any list was read. `gallery:list` pushes the state too. The card shows "Version x available" with Update (the gallery install, then the usual review of changes) or "Go to the shop" for a paid one, or "No longer in the gallery"; the tab shows how many have a new version. Nothing updates by itself.
- The Shards tab starts with two tiles ("Explore the gallery", highlighted, and "New shard"), then the install buttons and the authors' ones in labelled groups; icons are small inline SVGs (`ICONS`/`svgIcon()` in `desktop/app.js`, constant markup). In the desktop page, "Explore the gallery" in the Shards tab replaces the tab's content with the gallery (search, tag filter, per entry Free/Paid, Installed, "Version x available", "Needs LibreShard x", the risk badges, Install/Update/Buy, the permissions view and the page). An entry whose id another author's shard uses can't be installed over it. The shard card says "from the gallery".

**zip.js**
- `createZip([{ name, data }], { date })`: a plain zip (deflate, UTF-8 names, no dependencies), every entry dated `date` (now by default) in the MS-DOS format; zero, written before 0.4.1, is an invalid date. `filesUnder(root, { hidden })`: the plain files under a folder, links skipped, and with `hidden: false` names starting with a dot too. `shardZip(root)`: a shard folder as a `.libreshard`, files at the root, no hidden files or links.
- **Shard's page** (`shard:open-page`, `{ shard: id }` or `{ candidate: id }` for one waiting in the install review): opens the manifest's `url` with `shell.openExternal` after checking it again with `httpsUrl()`; the address never comes from the page.
- **Export** (`shard:export`, "Export…" on the cards of shards the user installed, not bundled or linked): refuses shards over the installer's limits (they couldn't be installed elsewhere), asks first when a panel has images imported from a Stream Deck profile (`importedImages()`), then a save dialog with `<id>-<version>.libreshard` in Documents. Logged as `shard-exported` (id, version, files, bytes).

**backup.js**
- `createBackup({ appVersion, config, rules, state, shards })` returns a zip (`zip.js`): `backup.json` (`format: 1`, the non-internal settings, `app-rules.json`, per shard `disabled`/`favorite`/`position`/`settings`, the ids of the shards the user installed, and `origins`: per installed shard its `source` and `copiedFrom`, apart from `shards` so the import summary's count of states doesn't change) plus `shards/<id>/…` for those shards and `originals/<id>.json`, the original panel.json of each copy (`createBackup({ …, originalFile })`) (never bundled ones or development links; links inside are skipped). Since 0.7.0 also `actionBindings` (`createBackup({ …, bindings })`: the keys the user chose for actions, per shard, bundled ones included), still `format: 1`, since an older version ignores the field. Never key approvals, devices, the log or what tablets store.
- `readBackup(file, { settings })` extracts with `installer.extractZip` (wider limits: 300 MB, 20,000 files) and `checkBackup()` keeps only valid values: each setting through its `valid()`, rules through `cleanRule`, origins through `cleanSource`/`cleanCopiedFrom`, action keys through `cleanBinding` (300 per shard at most), ids by the manifest's rule (also safe as folder names). `originalOf(id)` reads a copy's original panel.json (a plain file, at most 2 MB), or null. Refuses files that aren't LibreShard backups and newer formats.
- In `main.js`: `backup:export` (save dialog), `backup:pick` (open dialog → summary: settings that change, rules, states, shards to install and shards kept), `backup:apply` and `backup:cancel`. Applying uses `applySetting()` (the same path as Ajustes), `store.writeRules()`, `store.restoreState()` (drops settings values the manifest doesn't accept, never touches approvals) and `store.restoreBindings()` for shards already here, then queues the others: each goes through `prepareInstall()` and the usual review (`install:review`), one after another; its saved state and origin are applied after the user confirms it (`after`: `restoreState`, `restoreBindings`, then `restoreOrigin`, so a panel made on the old PC is still the user's own and a copy remembers its original), and cancelling one moves to the next. The origin isn't passed to `prepareInstall`: the review must not say "from the gallery" for a file that wasn't checked against it. Shards already here keep their own source. Shards already installed here are kept as they are. The window flags security settings (port, public networks, confirm devices, apps from the tablet) in the summary, and lists every action key the backup brings (`actionKeys`), flagging system shortcuts (`riskyActionKeys`): those keys need no approval, so the summary is where the user sees them.

**panel-format.js**
- A panel is a normal shard whose folder also has `panel.json`, the editor's source (see "Panels" in section 5). `validatePanel(raw, { files })` cleans it like `validateManifest`: known fields only, texts trimmed (60 characters, line breaks kept), colors `#rrggbb`, keys through `keys.parse`, cells inside the grid and not overlapping, unique page and button ids, images only as `images/<name>.png` (and present, when `files` is given). A problem with one button or one style value drops just that and is listed in `warnings` (an action that can't work, such as an unknown key or a missing page, turns the button into `none`, keeping its look); a problem with the whole panel (format, grid, pages, an unknown page `layout`, more than 300 different keys) is an error. The editor's own output has no warnings.
- `keysOf(panel)` gives `permissions.keys`, `imagesOf(panel)` the images in use. `buildShard({ panel, meta, template })` returns the manifest and the files to write: the template files, `manifest.json` (`minAppVersion` 0.4.0; a new panel gets `panel-<ascii slug>-<4 hex>`, at most 64 characters, and `1.0.0`; saving again raises the patch version and keeps the rest of `meta`), `panel.json` and `layout.js` (`window.LS_PANEL` and `window.LS_PANEL_NAME`, escaped so no text can close the script).
- `isOwnPanel(source)`: true for source `editor` or none; `copyName(name, format)`: the localized "Name (copy)", the name shortened so the whole fits 60 characters (the suffix never is); `copyOfPanel({ id, meta, format })`: the meta a copy starts with and `copiedFrom` (see the editor in section 3).
- `ShardStore` marks an entry `panel: true` when a user-installed (not bundled, not linked) folder has `panel.json`.

**streamdeck.js** and **streamdeck-keys.js**
- `readProfile(file, { target })` extracts the zip with `installer.extractZip` (paths, links, size, file count) and calls `convert(dir, { target })`, which finds format 3.0 (`package.json`, `Profiles/<UUID>.sdProfile/`, page folders named by UUID) or 2.0 (`<UUID>.sdProfile/` at the root, page folders named by the UUID in base32 without U, plus "Z"; `base32Uuid()`). Stream Deck 4.x (`oldFormat`), anything else (`notProfile`), a broken manifest (`invalid`) and no pages (`empty`) throw a `ProfileError` with that `code`; a zip the installer refuses is `notZip`.
- Pages follow `Pages.Pages` (the Default page only when it has buttons; listed pages missing from the file are counted), then folders as `openchild` buttons reach them (by `ProfileUUID`, each once, so cycles end; at most 50 pages). Only `Keypad` controllers become buttons (dials are counted). The grid comes from the model (`MODELS`, by the first five characters of `DeviceModel`; only `20GAA` = 5×3 was checked with an export) and grows to fit the buttons; a virtual device (`VSD2/…`) doesn't say its size, so its grid is the box of the buttons used.
- Actions: Hotkey with one key → press; with more (a sequence) → none; Hotkey Switch → toggle, or press when both keys are the same; Multimedia `actionIdx` 0 prev, 1 (or none) play/pause, 2 next, 3 stop (none: LibreShard has no Stop), 4 mute, 5 vol+, 6 vol−; `openchild` / `backtoparent` / `page.next` / `page.previous` → go to page / back / next / prev; Key Logic → its single press (the double and long ones are mentioned). Text, Open, Website, multi actions, the page indicator and plugins → none, with a reason code (`REASONS`). Labels keep `TitleAlignment` (bottom when unset, like the Stream Deck app), `FontSize` (≤10 small, ≥15 large), `TitleColor` (unless white) and `ShowTitle: false`; images (`States[n].Image`, only plain files inside the page's folder, up to 4 MB) come back as `src:<n>` into `images`, which `resolveImages(panel, files)` replaces with the final names. Returns `{ format, source, name, apps, model, panel, images, report, marks }`: `report` counts buttons, imported ones and each reason; `marks` is per button id `{ kind: 'none' | 'check', reason, detail }`. The style is the Key pad theme.
- `entryToCombo(entry, { source, target })`: `QTKeyCode` says the key (letters, digits, symbols by their ASCII code, Qt's special keys, F1–F24, media keys); `KeyModifiers` bit 16384 marks the keypad; the native code (Windows VK, or macOS key code when the profile comes from a Mac) only refines it (the keypad in older profiles), and when they disagree Qt wins and the button is marked to check. Modifiers: `KeyCtrl`/`KeyShift`/`KeyOption`/`KeyCmd` in older profiles, bits 2/1/4/8 in 7.6. Cmd from a Mac profile becomes `ctrl` on Windows and Linux (marked `mac`), `cmd` on a Mac; Win from Windows is `win` (`cmd` on a Mac). Pause, Clear, Caps Lock, Scroll Lock, Menu, Stop and the browser's Stop are `unsupported`. `sourceSystem()` reads `OSType`, else the `AppIdentifier` (`C:\…`/`.exe` Windows, `/…`/`.app` Mac).
- In `main.js`, `streamdeck:import` (from the desktop page, with a dropped file's path or a file dialog) refuses while the editor is open, re-encodes every image like `editor:add-image` (`nativeImage`, 288 px, `toPNG()`, `imageFile()`), names pages without a name ("Page n"; folders take the title of the button that opened them), writes each unimported button's reason into its `note`, validates the panel and opens the editor with it unsaved (`editing.imported = { report, marks }`; the extracted profile is removed right after reading its images). Logged as `streamdeck-imported` (format, model, source system, pages, buttons, imported, images; never names or titles).

**linux-session.js**
- `watchSessionEnd({ onEnd })` runs `gdbus monitor --session --dest <manager>` for the desktop in `XDG_CURRENT_DESKTOP` and calls `onEnd(manager)` once when the session is ending: GNOME's `ClientPrivate.EndSession` (the logout can no longer be cancelled; `QueryEndSession` is ignored because it can), or XFCE's `Manager.StateChanged` to 3 or 4. These are broadcast signals, so nothing registers with the session manager. Returns `stop()`, which `main.js` calls on process exit so gdbus doesn't outlive a normal quit. No gdbus or another desktop: nothing is watched (logged once).
- In `main.js`, `onEnd` and `powerMonitor` `shutdown` call `quitNow()`: release held keys for at most 100 ms, log `quit reason=…` and `app.exit(0)`, skipping the normal quit (closing windows), which takes longer than the time left.

**updates.js**
- `checkLatest({ current, fetch })` asks `https://api.github.com/repos/libreshard/libreshard/releases/latest` (the release marked "Latest": never a draft or a pre-release, so a version in its testing period isn't announced) with only `Accept` and a generic `User-Agent: LibreShard`, and answers `{ latest, newer }`. `compareVersions()` follows Semantic Versioning, pre-release tags included. `main.js` passes Electron's `net.fetch`.
- In `main.js`: the first check a minute after starting, then every 24 h, only while `checkUpdates` is on; `update:check` ("Buscar ahora" in About) asks even with it off. A newer version shows the `#update` banner (Download opens `LINKS.download`; "Ignore this version" saves `updateDismissed`, internal, so only a later version brings the banner back) and a line in About. Failures only go to the log.

**diagnostics.js**
- `buildDiagnostics(info)`: plain text with the app and Electron versions, the system (`systemLabel()`: "Windows 10.0.26300 x64", "Linux 6.8.0 x64 (x11)"), the detection provider, whether LibreShard runs as administrator (Windows), every non-internal setting, how many devices (and whether one is the local panel) and networks (and how many are VPNs), one line per shard (id, version, bundled/installed/development, enabled, keys waiting for approval, apps limit), rejected folder names and the last 200 log lines. Never device names, IP addresses, network names, tokens or the pairing code; the home folder becomes `~`.

**focus/**
- Providers all answer the same way: `name`, `available()`, `active()` → `{ exe, name, title, path }` (active-win adds `pid`, for the elevation check) and optionally `openWindows()`. `createFocus({ providers, cacheMs })` uses the first available one (`active-win`, then `linux-x11`, then `title`); the module itself exports a default instance.
- `linux-x11.js` asks the X server with `xprop` (`_NET_ACTIVE_WINDOW`, then `_NET_WM_PID`, `WM_CLASS`, `_NET_WM_NAME`) and reads `/proc/<pid>/exe`. It exists because on Linux npm silently drops active-win when there's no C++ toolchain, even though its Linux code needs none. `parseWindow()` is pure and tested on every OS.
- `check(entries)` returns `{ ok: true }` if any entry matches the foreground app, or `{ ok: false, reason, active, app }`: `reason` is `wrong-app` or `unknown`, `active` a readable description, and `app` the detected program (`{ exe, name, path }`, only when the provider knows it), so the user can allow it.
- `openApps()` lists programs with a visible window, once per executable (null if the provider can't list). `active()` is the raw detection (100 ms cache); a provider that throws counts as unknown, and each distinct error is logged once through the log given to `setLog()`.
- `apps.js`: an entry is `{ exe, name, path? }` (exact executable, compared without folder, case or `.exe`, so it works across systems) or `{ match }` (case-insensitive "contains" on the program's name and executable, or on the window title when that's all the provider knows). Plain strings are read as `{ match }`.
- Fails closed: if the active window can't be detected, it blocks.

**viewer/index.html + viewer/app.js** (plain JS, no dependencies)

Views:
- `#lock`: pairing screen (6-digit code form `#pairForm`, input `#code`, message `#msg`).
- `#menu`: grid of cards, one per shard (icon, name, author, description). With no shards it shows an empty state with instructions.
- `#stage`: holds the open shard's iframe `#frame`, the floating button `#fab`, an invisible `#scrim` that catches taps outside the panel, and the panel `#panel`. Its classes place the button: `fab-tr`, `fab-bl` or `fab-br` (none: top-left) and `fab-large` (56 px instead of 44, through `--fab`); the panel opens below a top button and above a bottom one, on the button's side.
- `#offline`: "Sin conexión con la PC. Reconectando…" notice.

State: `ws`, `authed`, `shards`, `current` (id of the open shard or `null`) and `held` (held keys, as `shardId|keys`).

Behavior:
- **Strings first:** `viewer/app.js` fetches `/api/strings` before showing anything (`stringsReady`); static text in `index.html` uses `data-i18n` / `data-i18n-aria`, and everything else goes through `t()`.
- **Pairing and authentication:** a paired viewer keeps its device token in `localStorage` (`device-token`), and the id of the PC it signed in with (`pc-id`, from `ok`/`paired`), and sends `{type:'auth', token, pc}`. Without one, it pairs with the QR token (`?pair=…` in the URL, removed from the address bar with `history.replaceState`) or with the code typed in `#lock`, sending a readable `deviceName()` such as "iPad · Safari". On `paired` it saves the token.
- **Close codes:** `4001` with a token means the device was revoked: the token is deleted and, if a QR token arrived with the URL, it pairs with that instead. `4009` with a token means another LibreShard answers at this address (it took `libreshard.local` while this tablet's PC was off, or that PC's id changed): the token stays, the lock says so (`viewer.otherPc`, shown once, so a code being typed isn't cleared) and offers pairing with this one, and the token is retried every 15 s (`OTHER_PC_RETRY_MS`), so the tablet comes back by itself when its PC answers here again; a QR token in the URL pairs with this one instead. Why: before 0.6.2 such a tablet got 4001 and forgot its token, so a second LibreShard on the fixed name (or a test instance) unpaired every tablet that reached it. Neither `device-token`, `pc-id`, `move-hint` nor `moved-to` travels to the fixed address. `4001` while pairing means a wrong or expired code or QR. `4029` shows "Demasiados intentos" with the wait from the preceding `error` message. Any other close shows the offline notice and retries every 1.5 s, but only with a saved token.
- **Live updates:** `shards-changed` refetches the list (and leaves a shard that disappeared); `paused` (also in `ok`/`paired`) shows a gold strip and releases held keys; `pending` shows "waiting for the PC" on the pairing screen; close code 4003 means the PC rejected the device. Shards with `pending` show "Permisos pendientes" on their card.
- **Favorites:** menu cards of favorite shards show a gold ★; the menu and the floating panel follow the server's order.
- **Recent, search and categories** (`renderMenu`): with 5 or more shards, a "Recientes" row of compact cards (`#recentBox`) shows the last 4 opened on this tablet, newest first (`localStorage` `recent`, a list of ids written by `showShard`; ids no longer in the list are skipped). With 9 or more, `#filters` shows a search box and, when the shards here have at least 2 categories, chips ("Todos" and those categories, in `TAGS` order; a shard without tags counts as `other`). The search matches name, author, description, apps and category names, ignoring case and accents (NFD without combining marks). While a search or a chip is active the recent row hides; nothing about the filter is stored. Returning to the menu repaints it, so the shard just closed is first in the recent row.
- **Live indicator:** the viewer sends `open` when a shard opens or the menu shows (and again after reconnecting); `focus` with `ok: false` shows a gold strip at the bottom (`#focusbar`) naming the shard's apps and the app in front.
- **Settings relay:** answers the shard's `{t:'settings', id}` with the shard's values from `/api/shards`, and forwards `settings` messages from the PC to the open shard as `{__libreshard, t:'settings', values}`.
- **Development reload:** `shard-files-changed` for the open shard reloads its iframe (with a `&v=` to bypass the cache).
- **Language, system and reserved corner for shards:** every shard is loaded as `/s/<session>/<id>/index.html?lang=<shardLang>&os=<platform>&corner=<tl|tr|bl|br>&cornerSize=<64|76>` (the first two from `/api/strings`, the corner from this device's floating button settings: 76 px for the large button); `shard-api.js` reads them. A shard already open keeps the corner it was loaded with: the settings can only be changed from the menu.
- **Session:** the viewer keeps the `session` of `ok`/`paired`, sends it with `/api/shards` and puts it in shard URLs; the menu loads only after signing in. If a later `ok` brings a different one (the PC restarted), the open shard reloads.
- **Shards by IP:** `ok`/`paired` carry `shardOrigin`, the PC's own private IPv4 address that this connection reached (`localOrigin(req.socket)` in `server.js`; `null` for loopback, IPv6 and public addresses), and the viewer CSP's `frame-src` allows it. When it differs from the page's own origin (the page was opened by `libreshard.local`), the viewer loads shards from there (`shardOriginFrom()` accepts only a private IPv4 address with a numeric port, rebuilt from its numbers). Why: once the browser's cache expires (a minute), Android takes ~0.7 s before it even sends the mDNS query for a `.local` name, and a shard's iframe looks the name up again for its own files, so opening a shard after a pause took 1.6–2.6 s by name against ~0.2 s by IP (measured on a Lenovo tablet, Android 13). The page and its WebSocket stay on the name, so a new IP still works: it comes with the next connection, and a different `shardOrigin` on reconnection reloads the open shard.
- **Moving to the fixed address:** the viewer accepts `fixedUrl` only as `http://libreshard(-2…9).local:<port>` (`fixedOrigin()`, the names `mdns.js` answers), and from `/api/move`'s answer it takes only the token, so it never fetches or opens another address it's given. When `ok`/`paired` brings a `fixedUrl` whose host isn't the page's (`movable()`; never in the embedded panel), the menu shows `#moveBanner` ("Usar la dirección fija" / "Ahora no", which stores `move-hint` = `off`) and the settings sheet always shows `#moveRow`. `moveToFixed()` first fetches `<fixedUrl>/api/strings` with `no-cors` (5 s), because some networks and older Android versions don't resolve `.local`: if that fails, a notice says so and the tablet stays. Then it posts its `localStorage` to `/api/move` (`carryStorage()`: settings first, then shards' saved data while it fits in 512 K characters; never `device-token`, `move-hint` or `moved-to`), stores `moved-to` (the fixed origin) and opens the returned URL. There, startup sees `?move=`, removes it from the address and sends `move`; `paired` stores the new token and writes `carry` (`applyCarry()`), before the list loads, so the start shard and the other settings apply at once. A failed `move` falls back to a token already saved at that address, else the lock says the link expired. Back at the old address, its token now gets 4001: with `moved-to` set, the lock says the tablet moved and `#movedLink` opens the new address.
- **Reconnection:** after the first sign-in, a new `ok` refetches `/api/shards` (`resync()`): shards or settings may have changed while the tablet was away (PC restarted, tab frozen in the background). The open shard gets its current settings, or the menu shows if it's gone.
- **Allow here too:** a `blocked` notice with `canAllow` gets a button "Permitir también en <app>" that sends `allow-app`; `allowed` confirms it.
- **Hash navigation:** `location.hash` is the open shard's id; empty means the menu. `route()` runs after authenticating and on every `hashchange`. Thanks to this, the tablet's Back button returns to the menu.
- **`showShard(s)`:** releases held keys, closes the panel, hides the menu and loads `/s/<session>/<id>/index.html` into the iframe. It doesn't reload if it's already the open shard.
- **`showMenu()`:** releases keys, sets the iframe to `about:blank` (unloads the shard) and shows the menu.
- **Floating button:** 44×44 px, top left respecting `safe-area-inset`, semi-transparent at rest. Opens a panel with "Menú principal", "Pantalla completa" and, under "Cambiar a", the other shards (excluding the current one).
- **Zoom:** a "Zoom − 100% +" row in the floating button's panel (50%–200%, 10% steps; tapping the percentage resets to 100%). The iframe shrinks and is scaled with `transform`, so the shard reflows like with browser zoom. Saved per shard in `localStorage` (`zoom:<id>`).
- **Screen kept on:** while in full screen, `keepAwake()` uses `navigator.wakeLock` if available. It only exists in secure contexts (HTTPS or localhost) and the tablet uses `http://IP`, so the usual case is the fallback: loop `viewer/nosleep.webm` (2 s black video with silent audio). It starts inside the user's tap (from `toggleFullscreen`) and stops when leaving full screen.
- **Shard data:** answers the shard's `save`/`load` by storing a string (max 64 KB) in `localStorage` under `shard-data:<id>`, with the id taken from `current`.
- **Full screen:** a button in the menu header and an option in the floating button's panel. Uses the Fullscreen API (with the `webkit` prefix for Safari) on the whole viewer, so it persists across shard switches. The label changes to "Salir de pantalla completa" on `fullscreenchange`. If the browser doesn't support it (iPhone), the option is hidden.
- **Embedded (`?embedded=1`, the local panel on the PC):** only the interface changes. With `window.libreshardPanel` (Linux) it adds the panel bar `#panelBar` and the grip `#panelGrip`, and moves `--st` down by the bar's height so the menu, `#fab` and the notices sit below it (not in full screen). No automatic full screen and no gear (`autoFullscreen()` is false, `#devBtn` hidden), no `keepAwake`, and `showLock()` hides the pairing form and says to reopen the panel (the app signs it in; a code can't help).
- **Automatic full screen:** tapping a menu card calls `enterFullscreen()` inside that tap (browsers only allow full screen during a user gesture), unless the tablet opted out. Leaving full screen is respected until the next card tap; "Cambiar a" in the floating panel never enters it. A refused request is silent here (the manual buttons show a notice).
- **This device's settings:** a gear button `#devBtn` in the menu header opens `#devSheet` (closed by `#devScrim`, Escape or opening a shard) with the checkbox "Abrir los shards en pantalla completa", on by default, "Vibrar al pulsar", on by default, the floating button's settings (corner, larger button, fade when not in use) and the version of the page (`#devVersion`). It also has "Cambiar de shard según la app del PC", off by default (`auto-switch` = `on`); "Al abrir la página, mostrar" (`start-shard` = a shard id; "El menú" by default), which `firstRoute()` applies only on the first sign-in and only when the address has no `#shard`, never on a reconnection, falling back to the menu if that shard is gone. There's no orientation lock: Android 12L and later ignore an app's orientation request on large screens (`ignoreOrientationRequest`, mandatory from Android 16), so `screen.orientation.lock()` never settles on a tablet; the tablet's own rotation lock does the job. Only what differs from the default is stored in `localStorage`: `auto-fullscreen` = `off`, `vibrate` = `off`, `auto-switch` = `on`, `fab-corner` = `tr`/`bl`/`br`, `fab-large` = `on`, `fab-fade` = `on`. The full screen checkbox (`#autoFsRow`) is hidden where there is no Fullscreen API, the vibration one (`#vibrateRow`) where `navigator.vibrate` is missing (Safari on iPad, Firefox on Android); the gear itself in the embedded panel, which always uses the defaults. Choosing a corner other than top-left shows a hint that some shards only keep that one clear.
- **Fading floating button:** with `fab-fade`, `wakeFab()` shows `#fab` fully and adds `.faded` (opacity 0.1) after 3 s without touching it. It's called when a shard opens and when the panel opens or closes. Only the opacity changes: the button keeps its place and size and takes taps the same. Taps inside the shard never reach the viewer, so they don't wake it.
- **Version and "reload to update":** `pageVersion` comes from `/api/strings` (the version that served the page) and every `ok`/`paired` carries the PC's current one. When they differ (the PC was updated while the tablet kept the page open, and the socket reconnected), `checkVersion()` shows `#updateBanner` at the top of the menu and a notice with "Recargar", once. It never reloads on its own: the user may be using a shard. Viewers older than 0.3 don't have this code, so the first update after 0.2 can't announce itself.
- **Auto-switch:** with the setting on, the viewer sends `auto-switch` once the shard list has loaded after `ok`/`paired` (the PC may answer at once) and whenever the checkbox changes. On `switch` it sets `location.hash` to that shard (full screen stays; the embedded panel always follows it, since the PC only sends it there while its setting is on), unless keys are held, the floating menu or the settings sheet is open, or the search box has focus: then it waits (checking every 300 ms) and a newer `switch` replaces the pending one. A shard the tablet doesn't list, or the one already open, is ignored.
- **Shard → PC bridge:** the `message` listener requires `e.source === frame.contentWindow`, `t` in `press|down|up` and a string `keys` or `action`. The shard id comes from `current`, never from the message. It also answers `t:'settings'` and `t:'actions'` requests with the shard's current values, and forwards `actions` messages from the PC to the open shard (`{__libreshard, t:'actions', values}`); an `unbound` answer shows a notice that the action has no key on this PC. It records `down`/`up` in `held` (each with the `up` message that releases it) and, on `press` and `down`, vibrates 15 ms with `navigator.vibrate` unless this device turned it off. Pairing and block notices always vibrate.
- **Safe release:** `visibilitychange` (screen hidden) and `pagehide` call `releaseHeld()`, which sends `up` for every held key.
- **Blocked action notice:** on `blocked` it shows a notice (`#toast`, 4.5 s) with the allowed apps and the active app, and vibrates with a different pattern. Menu cards show "Solo en …" when the shard is restricted. A `blocked` with `reason: 'self'` (LibreShard in front, from any device) shows "No se pulsó nada: LibreShard está delante…" instead, and one with `reason: 'elevated'` says the app runs as administrator and that LibreShard has to be opened as administrator too.
- **Untrusted content:** name, author, icon and description come from community manifests. The viewer renders them with `textContent` (never `innerHTML`), trims the description to 120 characters and uses only the first 2 characters of the icon.

**viewer/shard-api.js**
- Exposes `window.Shard` with `press`, `hold`, `release`, `save(data)`, `load()`, `settings()` (a promise with `{ id: value }`) and `onSettings(cb)` (called with the new values whenever the user changes them on the PC). `save` sends `{__shard, t:'save', data:<JSON>}`; `load` sends `{__shard, t:'load', id}` and the viewer answers the iframe with `{__libreshard:true, t:'data', id, data}`. `load()` returns a promise with the saved object or `null` (also if there is no answer within 1.5 s, for example with the shard opened on its own).
- **Actions** (0.7.0): `action(id)`, `actionDown(id)`, `actionUp(id)`, `actions()` (a promise with `{ id: { keys } | null }`, the key each action presses on this PC, null when it has none) and `onActions(cb)`. Declarative: `data-action` (tap, with `data-repeat` too; it wins over `data-key` on the same element) and `data-action-hold`.
- It's injected **at the end** of the shard's `index.html`, after its own scripts: `window.Shard` exists from `DOMContentLoaded` on.
- Implements the declarative mode: delegates `click` on `[data-key]` and `pointerdown`/`pointerup`/`pointercancel` on `[data-hold]`. On `pointerdown` it captures the pointer (`setPointerCapture`), so `pointerup` reaches the same button even if the finger or mouse leaves it.
- **Second finger:** browsers only fire `click` for the primary pointer, so a `[data-key]` tapped while another finger holds a `[data-hold]` (Alt + Tab) is pressed on that pointer's `pointerup`, if it lifts over the same button.
- **`data-repeat`** on a `[data-key]`: presses on `pointerdown` and, while the finger stays, again every `data-repeat` ms (default 100, 50–1000) after a 400 ms pause; stops on `pointerup`/`pointercancel`, hidden page or blur. Its `click` is ignored (a keyboard click, `detail` 0, still presses). For keys an injected held press doesn't auto-repeat (volume, brush size).
- **Reserved corner:** `Shard.corner` (`tl`, `tr`, `bl`, `br`, from `?corner=`; anything else is `tl`) and `Shard.cornerSize` (from `?cornerSize=`, 64–128, else 64). At load it sets `data-ls-corner` on `<html>` and, when the size isn't 64, `--ls-corner` inline, which `libreshard.css` uses (see `shard-base/`). Opened on its own (or in the editor's preview, which has no `shard-api.js`): top-left, 64.
- **Language and system:** `Shard.lang` (from `?lang=`, else `navigator.language`, lowercase) and `Shard.platform` (`windows`, `linux`, `mac`, or `''` when opened on its own). Optional translations: if the shard defines `window.SHARD_STRINGS = { en: {...}, es: {...} }` (in its own `strings.js`, loaded before `shard-api.js`), `[data-i18n]` (text) and `[data-i18n-aria]` (`aria-label`) are filled at load, `<html lang>` is set, and `Shard.t(key, vars)` / `Shard.translate(root)` serve JS. Lookup: exact language, its base, English, the key. Strings must be a script: the shard CSP forbids `fetch`. A shard without `SHARD_STRINGS` is untouched.

## 4. WebSocket protocol

The socket only opens with an allowed `Host`, an `Origin` equal to `http://<host>` and a private remote address. Messages are JSON, at most 4 KB.

Client to server:

| Message | When |
|---|---|
| `{ "type": "auth", "token": "…", "pc": "…" }` | First message of a paired device. `pc` (optional) is the id of the PC it paired with, from its last `ok`/`paired` |
| `{ "type": "pair", "code": "123456", "name": "iPad · Safari" }` | Pairing with the code typed by hand |
| `{ "type": "pair", "token": "…", "name": "…" }` | Pairing with the QR's one-time token |
| `{ "type": "move", "token": "…" }` | First message at the fixed address, with the token from `/api/move` |
| `{ "type": "press", "shard": "id", "keys": "ctrl+c" }` | Press and release |
| `{ "type": "down", "shard": "id", "keys": "shift" }` | Hold |
| `{ "type": "up", "shard": "id", "keys": "shift" }` | Release |
| `{ "type": "press" \| "down" \| "up", "shard": "id", "action": "mute" }` | The same for a named action: the PC presses the key the user set for it |
| `{ "type": "allow-app", "shard": "id" }` | After a block: add the program the PC detected to this shard's apps |
| `{ "type": "open", "shard": "id" }` | The tablet opened this shard (`null`: back to the menu); drives the live indicator |
| `{ "type": "auto-switch", "on": true }` | Turn auto-switch on or off for this connection (off until sent) |

Server to client:

| Message | Meaning |
|---|---|
| `{ "type": "ok", "device": { "id", "name" }, "paused", "version", "session", "fixedUrl", "shardOrigin", "pc" }` | Token accepted. `pc` is this PC's id (option `pcId`, `null` without one); `version` is the app's (option `appVersion`); `session` unlocks the shard list and files (see the HTTP routes); `fixedUrl` is the PC's fixed address or `null`; `shardOrigin` is where to load shards from (see "Shards by IP") or `null` |
| `{ "type": "paired", "token", "device": { "id", "name" }, "paused", "version", "session", "fixedUrl", "shardOrigin", "carry"? }` | Paired, or moved (`carry`: the storage the tablet brought): the viewer must keep `token`, the server never sends it again |
| `{ "type": "pending" }` | Valid code, but the user must accept the device on the PC first |
| `{ "type": "error", "code": "pair-rejected" }` | The user rejected the device (then 4003) |
| `{ "type": "paused", "value": true }` | The PC was paused or resumed |
| `{ "type": "shards-changed" }` | Shards were installed, removed, approved, enabled or disabled: refetch `/api/shards` |
| `{ "type": "error", "code": "pair-failed" }` | Wrong or expired pairing code (the socket then closes with 4001) |
| `{ "type": "error", "code": "rate-limited", "retryAfter": 30 }` | Too many failed pairing attempts (then 4029) |
| `{ "type": "error", "code": "too-many-held" }` | Already holding 10 combos |
| `{ "type": "error", "code": "key-unavailable", "keys": "f13" }` | This PC's keyboard map has no such key (F13–F24 on many Linux setups); nothing was pressed |
| `{ "type": "denied", "shard", "keys" }` | The shard didn't declare that key |
| `{ "type": "denied", "shard", "action" }` | Unknown action, or its default key is waiting for approval |
| `{ "type": "unbound", "shard", "action" }` | The action has no key on this PC; nothing was pressed |
| `{ "type": "actions", "shard", "actions": { "id": { "keys" } \| null } }` | The user changed that shard's action keys on the PC, or approved them |
| `{ "type": "allowed", "shard", "app" }` | The program was added to the shard's apps |
| `{ "type": "focus", "shard", "ok", "active", "apps" }` | The open shard became active (`ok`) or paused because another app is in front; sent only on changes |
| `{ "type": "switch", "shard" }` | Auto-switch: the app in front changed and this shard is made for it; open it |
| `{ "type": "settings", "shard", "values" }` | The user changed that shard's settings on the PC |
| `{ "type": "shard-files-changed", "shard" }` | A development shard's files changed: reload it if open |
| `{ "type": "error", "code": "allow-failed" }` | Nothing to allow (setting off, no recent block, another shard) |
| `{ "type": "blocked", "shard", "keys", "apps", "active", "reason", "canAllow"?, "app"? }` | The shard is limited to other apps (`apps` are readable labels). With `canAllow`, the tablet may answer `allow-app`; `app` is the detected program's name. `active` is what's in the foreground and `reason` is `wrong-app` or `unknown`. `reason: 'self'` (any device, `apps` empty): LibreShard itself is in front. `reason: 'elevated'` (`apps` empty, `active` is the app's name): the app in front runs as administrator and LibreShard doesn't |

Close codes: `4001` unknown or revoked device, wrong pairing code, unknown move token, or a message before authenticating; `4003` the PC rejected the device; `4008` no authentication within 10 s; `4009` unknown token from a tablet that names another PC (`auth` with a `pc` that isn't this one: the server only tells the mismatch, never its own id); `4029` rate limited; `1008` message flood; `1009` message too large.

Full flow of a tap:

1. The user taps `<button data-key="ctrl+shift+f13">` inside the iframe.
2. `shard-api.js` calls `parent.postMessage({__shard:true, t:'press', keys:'ctrl+shift+f13'}, '*')`.
3. The viewer checks that the message comes from the current iframe and sends `{type:'press', shard:'discord-basico', keys:'ctrl+shift+f13'}` over WebSocket.
4. The server checks that the socket is authenticated, that the message passes the rate limit and field checks, and that `ctrl+shift+f13` is in the shard's `allowed`.
5. If the shard has restricted apps, `focus.check()` checks the foreground app. If it doesn't match, the server replies `blocked` and the flow ends here.
6. `parse()` converts the combo and the server presses each key separately (modifiers first, 15 ms between keys), waits `TAP_MS` (60 ms) and releases them in reverse order.

Pairing flow:

1. The PC window shows one QR per network, each with the current one-time token, and a 6-digit code. The user scans whichever QR works with the tablet, or opens the viewer's address and types the code.
2. The viewer sends `pair`; the server checks the code, creates the device, rotates the code and answers `paired` with the device token, which the viewer keeps.
3. From then on the viewer signs in with `auth` and its token. The menu appears; tapping a card changes the hash to `#<id>` and opens the shard.
4. From the floating button the user can go back to the menu or jump to another shard.
5. A tablet that paired by IP can later move to `libreshard.local` (see "Moving to the fixed address" in the viewer section): same device, new token.

## 5. Shard format

A folder with at least `manifest.json` and `index.html`. It can include CSS, images and local fonts.

```json
{
  "id": "my-shard",
  "name": "My shard",
  "author": "user",
  "version": "1.0.0",
  "icon": "⭐",
  "description": "One line for the menu card",
  "permissions": { "keys": ["ctrl+c", "ctrl+v", "shift"] }
}
```

- `id`: lowercase letters, digits and hyphens only. Must be unique. It's also the URL hash.
- `name`: shown in the menu and in the floating button's panel.
- `icon` (optional): an emoji or a letter. Without an icon, the name's initial is used.
- `description` (optional): one line for the menu card (120 characters max).
- `apps` (optional): list of applications where the shard may act (see below). Without this field, the shard acts in any app.
- `tags` (optional): up to 3 categories from the gallery's closed list (`TAGS` in `manifest.js`: `games`, `streaming`, `creative`, `video`, `audio`, `office`, `development`, `desktop`, `accessibility`, `other`), which the tablet's menu filters by. Unknown values are dropped (`cleanTags`) instead of rejecting the shard, so one made for a later version with more tags still installs; anything but a list of texts is an error. Shown on the PC's card and named in each language by `gallery.tag.*`.
- `permissions.keys`: closed list of combos the shard may type. They are compared normalized.
- `author` is shown on the card. `version` is informational and not used in logic.
- `minAppVersion` (optional): the oldest LibreShard version the shard works with, such as `"0.2.0"`. On older versions the shard is skipped with an explanation.
- `license` (optional): an SPDX license identifier or expression (`MIT`, `GPL-3.0-or-later`, `LicenseRef-Proprietary`), up to 64 characters; only its shape is checked. `url` (optional): the shard's page, `https://` only, up to 300 characters, no user name or password (`httpsUrl()`). A malformed one rejects the shard like any other bad field. Both show on the PC (install review, shard card with a "Shard's page" button), never on the tablet. Bundled shards carry `Apache-2.0` and their folder in the repository. Shards published in their own repository should set it.
- Installing: the PC window installs from a `.zip`, a `.libreshard` (a zip with another extension, opened by double click once packaged) or a folder, after a review screen. A shard copied by hand into the shards folder also appears (hot reload), but its keys stay blocked until approved in the window.
- `settings` (optional): settings the user can change on the PC, read by the shard with `Shard.settings()` and `Shard.onSettings(cb)`. Up to 30, each `{ id, type, label, default, ... }` with type `toggle`, `select` (`options`: texts or `{ value, label }`), `number` (`min`, `max`, `step`), `text` (`maxLength`, up to 200) or `color` (`#rrggbb`). A label is a text or `{ "en": "...", "es": "..." }`. Values are always checked against the declaration; an invalid declaration rejects the shard.
- `actions` (optional, 0.7.0): named actions, so the user picks on the PC which key each one presses and the tablet only names the action. Up to 300, each `{ id, label, group?, kind?, default? }`: `id` lowercase letters, digits and `- _ . /` (80 max, never starting with `.` or `/`, unique); `label` and `group` (the Actions window and the review group by it) a text or one per language; `kind` only `keys` for now; `default` a combo, or one per system (`windows`, `linux`, `mac`) and per Linux desktop (`gnome`, `kde`, `xfce`, `cinnamon`, `mate`, `lxqt`, `budgie`, which wins over `linux`), with `null` for "no key there". An action without a default on this system starts with no key. Default keys go through the review like `permissions.keys`; a key the user picks doesn't. A shard may have both `actions` and `permissions.keys`.
- **Development mode:** "Load in development…" links a folder instead of copying it. Saving any file reloads the shard on the tablets showing it; changing `manifest.json` reloads its declaration (new keys need approval again).
- The manifest is validated when it loads: unknown keys, wrong types or a bad id make the shard be skipped (the PC window lists it). Text fields are trimmed to their limits (name 60, description 300…) and unknown fields are dropped.

Usage from HTML/JS:

```html
<button data-key="ctrl+c">Copy</button>     <!-- presses on tap -->
<button data-hold="shift">Shift</button>    <!-- held while the finger is on it -->
<button data-key="volup" data-repeat>+</button>  <!-- presses, then repeats while held (data-repeat="150": every 150 ms) -->
<button data-action="mute">Mute</button>    <!-- presses the key the user set for the action "mute" -->
<button data-action-hold="talk">Talk</button>  <!-- holds it while the finger is on it -->
<span data-i18n="title">My shard</span>      <!-- filled from window.SHARD_STRINGS if the shard has it -->
<script>
  Shard.press("f5");
  Shard.hold("shift");
  Shard.release("shift");
  // The shard's own settings (the iframe has no localStorage): the viewer stores them on the tablet
  document.addEventListener('DOMContentLoaded', async () => {
    const cfg = (await Shard.load()) || {};
    Shard.save({ ...cfg, theme: 'dark' });
    // The PC's system ('windows', 'linux', 'mac') and the language, for shards that adapt
    if (Shard.platform === 'linux') { /* ... */ }
    console.log(Shard.lang, Shard.t('title'));
  });
</script>
```

**Languages (optional).** A shard can be in one language only, or ship several: a `strings.js` with `window.SHARD_STRINGS = { en: {...}, es: {...} }`, loaded before the shard's own scripts, plus `data-i18n` / `data-i18n-aria` in the HTML and `Shard.t()` in JS. The viewer passes the language chosen on the PC, else the tablet's; missing texts fall back to English, then to the key. It must be a script, not a JSON file: the shard CSP forbids `fetch`. `name` and `description` in the manifest are plain text (the bundled shards use English).

**Template:** [docs/shard-template/](docs/shard-template/) is a minimal shard for authors, with the manifest explained in its README.

**AI assistant guide:** [docs/ai-assistant.md](docs/ai-assistant.md), for users who don't write code: when the editor is enough, what to give the assistant (`docs/shards.md` and the template), a prompt with the rules (no network, relative units, the free corner, 48 px, `data-key`/`data-hold`/`data-repeat`, a complete `permissions.keys`, `Shard.save`), trying it with "Load in development…", and the key review as the safety check. The Shards tab links to its web version (`LINKS.aiGuide`); keep both in step with section 5.

**Panels.** Shards made with the editor (0.4) are normal shards with one more file, `panel.json` (`format: 1`): a grid (`cols`/`rows`, 1–24, the same on every page), `pageBar`, an optional `style` (theme, background, buttons, page tabs, spacing, text) and `pages` (`id`, `name`, `layout: "grid"`, reserved for a future free-form mode, and `buttons`). Each button has an `id`, `col`/`row`/`w`/`h` and a `type`: `press`, `hold`, `repeat` (`key`, `repeat` ms), `toggle` (`keys`: two, and `alt`, the look of the second state), `page` (a page id, `back`, `next` or `prev`), `label` (text only) or `none` (no action, drawn dimmed; imported buttons that can't work), plus `label`, `labelPos`, `labelSize`, `icon` (`builtin`, `emoji` or `image`), `color`, `textColor`, `bgImage` (an image covering the button, under its icon and text; pressed, the pressed color goes over it at 45 %) and `note`. The rest of the folder comes from `desktop/panel-template/` (`index.html`, `libreshard.css` with `shard-base/panel.css`, `libreshard.js`, `themes.js`, `panel.js`) and `layout.js`, which carries `panel.json` as a script because the CSP forbids `fetch`. `shard-base/panel.js` draws it with `textContent` and `data-key`/`data-hold`/`data-repeat`; it handles toggles (`Shard.press`, state per button id in `Shard.save`, on that tablet) and page changes itself, including swiping between pages (0.6.3; `swipeStep(dx, dy, ms, width)` decides: mostly sideways and at least 15 % of the width (60 px minimum) or a 40 px flick within 300 ms; touch and pen only and only with `window.Shard`, so never in the editor's preview; no wrap-around; listeners on the document once, for the panel drawn last; the click the touch then fires is swallowed on `window` in the capture phase so a swipe never presses, while a touch starting on `[data-hold]`/`[data-repeat]` (pressed on touch already) or the page tabs, or a second finger, means no swipe; `.lsp-swipe .ls-body` gets `touch-action: pan-y pinch-zoom` so a sideways move between buttons isn't taken as a browser pan, which would cancel the touch). It draws without `Shard`, so the editor's preview can call `LibrePanel.render()`. The format can still change before 1.0.

**Panel themes** (`shard-base/themes.js`, MIT-0, `window.LS_THEMES` or `module.exports`): `libreshard`, `light`, `contrast`, `oled` and `keys`, each a set of base colors (the `--ls-*` variables) and default settings in the shape of `style`. `resolve(style)` puts the panel's own settings over its theme's (group by group for `button` and `text`); `contrast(a, b)` is the WCAG ratio. `panel.js` sets the theme's variables and `color-scheme` on `<html>`, then the resolved settings as `--lsp-*`. The LibreShard theme has no background setting, so the base styles' navy with its glow stays, and its values reproduce the old look (a radius of 18 is `min(18px, 1.8vmin)`, like `--ls-radius`). `base.css` didn't change: `panel.css` already overrides what themes touch, so the bundled shards are untouched.

Supported keys (aliases in `keys.js`): letters `a-z`, digits `0-9`, `f1`-`f24`, `ctrl`, `shift`, `alt` (left; also `lctrl`, `lshift`, `lalt`), `rctrl`, `rshift`, `ralt` (right), `win`/`meta`/`cmd`, `enter`, `esc`, `tab`, `space`, `backspace`, `delete`, `insert`, `home`, `end`, `pageup`, `pagedown`, arrows `up/down/left/right`, `comma`, `period`, `minus`, `equal`, `grave`, `slash`, `backslash`, `semicolon`, `apostrophe`, `lbracket`, `rbracket`, numpad `numpad0`-`numpad9`, `numpadplus`, `numpadminus`, `numpadmul`, `numpaddiv`, `numpaddot`, `numpadenter`, `numlock`, `print` (also `printscreen`), and media `mute`, `volup`, `voldown`, `playpause`, `next`, `prev`. `+` separates keys, which is why numpad plus is written `numpadplus`.

### Limiting a shard to certain apps

So that a shard only acts in the apps it was designed for, add `apps` to the manifest:

```json
"apps": ["photoshop", "affinity photo"]
```

- These are suggestions: each string is a text rule, compared **case-insensitively and as a partial match** with the program's name and executable (`photoshop` matches `Adobe Photoshop 2025` and `Photoshop.exe`). Prefer specific strings (`adobe photoshop` rather than `ps`).
- If none matches, the PC doesn't run `press` or `down`, and the tablet shows a notice with the allowed apps and the app that was active. `up` (release) always runs, so no key is left stuck.
- If the active app can't be detected, the action is blocked.

**The user decides.** In the PC window, "Apps" on each shard opens an editor: "In any app" or "Only in these apps", adding programs from the open windows, with "Detect app", or as text. Programs are saved by executable, which is exact. From the tablet, a blocked tap offers "Permitir también en <app>" (setting "Allow apps from the tablet", on by default).

**User rules (`app-rules.json`).** What the editor saves, in `<userData>/app-rules.json`. It can also be edited by hand:

```json
{
  "edicion-imagen": {
    "mode": "only",
    "apps": [
      { "exe": "Photoshop.exe", "name": "Adobe Photoshop 2025" },
      { "match": "affinity photo" }
    ]
  },
  "multimedia": { "mode": "any" }
}
```

- The key is the shard's `id`. The user's rule **replaces** the manifest's; deleting it (or "Restore suggestions") goes back to the manifest.
- The file reloads on save; no restart needed. If it ends up with invalid JSON, the previous rules are kept, a warning is logged, and the editor refuses to save until it's fixed.

### Design rules for shard authors

- The shard takes **the whole tablet screen**. Design with relative units (`%`, `vw`, `vh`, `grid`, `flex`) so it works across sizes and orientations.
- **Keep the floating button's corner free (about 64 px, more with the large button)**: the viewer draws it on top. It's top-left unless the user moved it; `Shard.corner` and `Shard.cornerSize` say which and how much, and `libreshard.css` (`.ls-head`, `.ls-sheet`, `.ls-close`) follows them by itself.
- Buttons should be comfortable for a finger (at least ~48 px).

### Restrictions the server applies to shard content

CSP on every shard file:

```
default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline';
img-src 'self' data:; font-src 'self' data:; connect-src 'none'; form-action 'none'
```

Consequences for authors: no `fetch`, WebSocket or internet resources (no CDNs, no Google Fonts). Everything must live inside the shard folder or be embedded as `data:`.

### Bundled shards

All of them use `shard-base/` (`libreshard.css`, `libreshard.js`, copied in by `npm run shards:base`), English, Spanish, French and Portuguese texts in `strings.js` (and in their settings and action labels), and English `name`/`description`. Since 0.7.0 the four whose keys depend on the program or the system use actions (`LS.actions(apply)` and `LS.showActions(values, none)` in `libreshard.js` show each action's key on its buttons, and dim those without one with `.is-unbound`), so the user can change any key in **Actions**; Media and Numpad keep `data-key` (hardware keys nobody reassigns). Their help texts name a shard as the Shards tab shows it, which is the manifest's English `name`. Their combos were checked in the real apps (2026-11, Windows 11, Ubuntu 24.04 GNOME 46 on Xorg, XFCE 4.18); each `shard.js` says how.

| id | Name | Teaches | Notes |
|---|---|---|---|
| `multimedia` | Media | `data-repeat` (volume) | No apps restriction. |
| `teclado-numerico` | Numpad | `settings` (calculator/phone layout) | Numpad keys type digits only with Num Lock on (Windows and X11 turn them into navigation keys otherwise), so it has a Num Lock key. |
| `videollamadas` | Video calls | actions in `group`s, a setting that picks the group, two-tap confirm | 15 actions, `<program>-<button>` (`zoom-mic`, `teams-mic`, `meet-mic`…); the "Program" setting picks which ones the buttons name. Zoom (checked in its shortcut settings, not in a meeting), Teams and Meet (checked in meetings). Meet has no leave shortcut, so `meet-leave` has no default. |
| `escritorio` | Desktop | action defaults per desktop, the risk review (`win`, `ctrl+alt`), `data-hold` + `data-key` (Alt + Tab) | Editing keys are `data-key`; the system's shortcuts are actions with `windows`, `linux` (GNOME's, for any desktop without its own) and `xfce` defaults, `null` where there's no such shortcut. Windows ignores an injected Win+L, so "Lock" without a key says so there and takes no taps. |
| `discord-basico` | Discord | actions with a default per system, global keybinds the user records with a "Send" button (it sends the action's current key), `data-action-hold` push to talk | Defaults: Windows `ctrl+shift+F13–F17`, Linux `ctrl+shift+F1–F4, F6`. |
| `desarrollo` | VS Code | plain `data-action`, `apps` | VS Code's default shortcuts as defaults, so someone who changed one in VS Code changes it in Actions too. Format is `shift+alt+f` on Windows and `ctrl+shift+i` on Linux (Linux unchecked). |

`test/bundled-shards.test.js` loads them all (none rejected, every key parses, nothing pending), checks that every action has a default on Windows, GNOME and XFCE except the known gaps, that every action a page or `shard.js` names is declared (and Video calls' program × button pairs match its actions), complete manifests, up-to-date base copies, matching `en`/`es` keys, and complete `fr`/`pt` texts (same keys and placeholders) and settings labels.

**Moved to the gallery** (`moved.js`): `obs` (now "Stream Control") and `edicion-imagen` came with the app until 0.5.1 and live in [libreshard/gallery-shards](https://github.com/libreshard/gallery-shards) since 0.5.2, with the same ids, so what `shards-state.json` and `app-rules.json` keep under them (settings, favorite, position, rules) comes back when they're installed from the gallery; their keys go through the usual review. On the first start of a version with `MOVED`, the internal setting `moved` (`{ pending: [ids] }`, null before) is decided once by `firstPending()`: every moved shard for someone whose `config.json` existed before this start (loadConfig writes it on the first one), except those they had disabled; nothing for a new install. The state carries `moved` (`offered()`: pending and not installed, with `name` and the old name `was`), shown as the `#moved` banner (and the support banner waits): one **Install <name>** button per shard (`gallery:install`, then the review) and **No, thanks** (`moved:dismiss`, which empties the list). Installing a moved id by any route drops it from `pending` (`install:confirm`). Logged as `shards-moved` (offered) and `moved-notice` (answer). A new id is added to `MOVED` only once its gallery entry is live.

## 6. Security model

Principles that **must not be broken** when changing the code:

1. Permission checks live in the server (`server.js`), never only in the viewer.
2. The iframe must not get `allow-same-origin`. With it, the shard could reach the viewer's `localStorage` (where the device token lives) and its DOM.
3. The viewer identifies the shard by `e.source` and its own state (`current`), not by data in the message.
4. No shard can run shell commands or open programs. If that's ever added, it must be a separate, explicit permission that is visible at install time.
5. Shard files are resolved with `path.resolve` and checked to stay inside the shard folder.
6. All text coming from a manifest is rendered with `textContent`. Never `innerHTML` with community data.
7. The menu, the floating button and the panel live in the viewer, outside the iframe.
8. The foreground app check lives in the server and fails closed: if it can't determine the active app, it blocks. Releasing keys (`up`) is never blocked.
9. A shard's saved data is stored under the id from `current`, never under an id from the message, and has a size limit. A shard can't read another's.
10. There is no permanent shared secret. Pairing codes are short-lived and single-use; each device has its own token, and only its hash is stored. Every server-side check of a code or token is constant-time. Moving to the fixed address uses a one-time token too (60 s, bound to the device) and replaces the device's token instead of adding a device.
11. The server only answers to its own hostnames and addresses and, by default, to private networks; the WebSocket also requires the viewer's own `Origin`. This stops web pages in the PC's browser and DNS rebinding from reaching the socket.
12. Only pairing attempts are rate limited, never device tokens, so failing on purpose can't lock real devices out.
13. Every protocol limit (message size, rate, queue, held combos, connections) has a test. `up` is never dropped or blocked.
14. A user shard can only type keys the user approved (`shards-state.json`). The review shows every key, flags system combos and text typing, and never hides keys that were added since the last approval. The same goes for the default keys of actions (`approvedActions`, by the combo approved, so a changed default is pending again); a key the user picks for an action is approved by picking it, and the tablet can only name an action, never its key. Panels saved in the editor are approved as saved: the user chose each key on this PC, and the editor shows the same warnings as the review while they do.
15. The desktop window and the panel editor have no Node access: everything goes through their preloads and IPC handlers that check the sender (each window answers only its own channels) and every argument. Zips are extracted with path, symlink and size checks, and uninstalling never follows links.
16. On the user's network, besides the server's port, the app answers mDNS on UDP 5353 (`mdns.js`): only A records for `libreshard.local`, only on the subnet a query comes from, and only to private addresses unless public networks are allowed.
17. Connections outside the user's network: the check for new versions (`updates.js`, GitHub's latest release, can be turned off with `checkUpdates`, never downloads or installs anything), the gallery's index (`gallery.js`, libreshard.com, when the user opens the gallery and, under `checkUpdates`, with the daily check when user-installed shards exist) and, only when the user asks, downloading a shard (`download.js`: https only, public servers only, checked at connect time and on every redirect, 50 MB, 60 s; the usual review follows). Both send a generic User-Agent and nothing about the user, devices or shards, and never involve the tablet. Any other outgoing connection needs the same scrutiny and must be documented in `SECURITY.md`.
18. Importing a backup never approves keys or adds devices: every shard in it goes through the install review, settings and values are checked as if typed in Ajustes, and nothing applies before the user sees the summary. Action keys the user chose are the exception, since choosing them was the approval: the summary lists every one and flags system shortcuts.

Known limitations:

- Traffic is unencrypted HTTP/WS on the local network. Someone sniffing the network could capture a pairing code or a device token; the code expires quickly and the device can be revoked. HTTPS with a local certificate was tested and left for research (see §9).
- If the app is killed abruptly while a key is held, the key stays pressed. A normal quit releases everything (`releaseAll`), and a dropped connection releases that socket's combos.
- Limiting a shard to certain apps **prevents mistakes, not attacks**. It protects against an accidental tap in the wrong app, but the shard's author writes the `apps` field and a malicious one can leave it out. What really protects is the key permissions validated by the agent and the user's review at install time. Also, the active app is checked right before acting; a few milliseconds pass between the check and the keypress.

## 7. Local development guide

Requirements: Node.js LTS and Windows, macOS or Linux (X11).

```bash
npm install
npm start          # opens the app and the server on the configured port (7878 by default)
npm test           # node:test suite, no extra dependencies
npm run test:linux # the suite plus real key injection and app detection on Linux (needs Docker)
npm run shards:base # after editing shard-base/: copies libreshard.css/.js into every bundled shard and rebuilds desktop/panel-template/
```

Testing without a tablet: the **This PC** card in the Connect tab opens the local panel. To debug a shard, open `http://localhost:7878/` in a browser instead, type the code shown in the window and use the developer tools on the iframe (the panel never takes the focus, so its developer tools can't be opened). Keys pressed from that browser land in the browser itself, since it is in front.

What needs a restart:

- Changes in `viewer/`: just reload the tablet page.
- Changes only to a shard's HTML/CSS: reload the tablet.
- Changes in `app-rules.json`: reload on their own when saved (up to ~1 s).
- New shards, or changes to a manifest in the user's shards folder: picked up on their own (hot reload). Bundled shards (`shards/`) are read at startup.
- Changes in `config.json` or `devices.json` made by hand: restart the app. The Ajustes tab saves settings directly; port and public networks still need a restart (the window offers it).
- Changes in `desktop/`: restart the app (the window blocks navigation, reloads included).
- Changes in `main.js`, `server.js`, `shard-store.js`, `installer.js`, `pairing.js`, `manifest.js`, `net.js`, `focus/`, `keys.js`, `log.js` or `i18n/`: restart `npm start`.
- What the app did and what failed: `<userData>/logs/libreshard.log` (in development it's also printed to the terminal).

Tests (`test/`):

- `keys.test.js`, `focus.test.js`, `net.test.js`, `pairing.test.js` and `manifest.test.js`: unit tests.
- `server.test.js` also covers sessions: no list or files without one, the old `/shards/` path gone, one token per device across connections, expiry after the grace period, and unpairing ending it.
- `server.test.js`: starts the real server on a random port with a fake keyboard, a fake `focus` and an in-memory paired device (from `test/helpers.js`), and talks to it over WebSocket and HTTP: tokens, pairing, rate limiting, revocation, `Origin` and `Host` checks, headers, denied keys, blocked apps, `up` never blocked, release on disconnect and on quit, every protocol limit, manifest validation, repeated ids, path traversal through links and dotfiles, user rules and `EADDRINUSE`.
- When a test needs symlinks it creates junctions (`fs.symlinkSync(target, path, 'junction')`), which Windows allows without administrator rights.
- `bundled-shards.test.js` loads every bundled shard and checks manifests, keys, base copies and the panel template (`tools/build-shard-base.js --check` does the same from the command line) and translations.
- `themes.test.js`: every theme's values are valid panel style, settings combine with the theme's, contrast follows WCAG and every theme keeps 4.5:1 between text and buttons.
- `streamdeck.test.js`: synthetic 3.0 and 2.0 profiles (base32 folders): pages, nested folders and a cycle, missing pages, Default, title styles, images (hostile paths too), Mac shortcuts, Key Logic, dials, the errors, a hostile zip, the key tables and that every reason has its strings. Real profiles never enter the repository.
- `moved.test.js`: who is offered the moved shards (everyone who updates, except a disabled shard; nobody on a new install), the saved answer, and that a moved shard installed from the gallery gets back its favorite, settings and rules. `packaging.test.js`: every local module `main.js` loads (following `require`) is in `build.files`, since a missing one only breaks the packaged app.
- `layout.test.js`: the modifiers a layout needs (a fake `VkKeyScanW` with the Latin American answers), the fallback when koffi is missing or fails, `withLayout`, and the server pressing and releasing a symbol with its modifiers, a held one released with exactly what it pressed after a layout change or a dropped connection.
- `gallery.test.js`: the index (bad entries left out, formats, paid entries), files matching their entry, installed shards matched by source or by id and author, a shard saved by the editor (a copy) never taken for an entry, gallery links, and `downloadText`.
- `links.test.js`: only `install` with an url is understood; the link is found in a command line.
- `download.test.js`: https only, literal and resolved private addresses refused (a real request to `localhost` included), redirects (to http, to private servers, loops), HTTP errors, size limits (announced and streamed), time limit, and no temporary files left behind. `net.test.js` covers `isPublicAddress`.
- `zip.test.js`: the installer reads back what `createZip` wrote (with real dates), and an exported shard or panel installs with the same manifest and files, without hidden files or links.
- `keycodes.test.js`: every key the editor offers parses, and captured keydowns become the right names on Windows (virtual-key codes, a Spanish layout included), Linux and macOS.
- `panel-format.test.js`: panel.json validation with hostile values, the 300-key limit, ids, `layout.js` escaping, which panels are the user's own, the copy's name and meta, and that a generated folder passes the install review. How a panel looks and behaves is checked with Edge in headless mode (`--screenshot`, and `--dump-dom` with a probe script that fakes `Shard`).
- `panel-swipe.test.js`: which finished touches `swipeStep` counts as a page swipe (distance, flicks, direction, slow or diagonal moves), with `shard-base/panel.js` run in a bare `vm` context. The touch handling itself is checked on a real tablet.
- `shard-store.test.js` and `installer.test.js` cover approvals, enable/disable, install/replace/refuse, sources (all four kinds, hostile shapes), copies (what they remember, their original panel.json, cleanup on uninstall, restoring from a backup, and the whole save-as-copy flow with the functions `editor:save` uses), uninstall through links, hot reload, and hostile zips (built by the tiny writer in `test/zip.js`, which real zip libraries won't do). `i18n.test.js` keeps the languages in sync.
- `test/linux/` builds a Debian image with Xvfb, openbox, xdotool and xmodmap, runs `npm test`, then `injection.js`: it opens an `xev` window (giving it `_NET_WM_PID` and `WM_CLASS`, which real apps set and active-win needs), checks detection by executable, and types combos one per process (`type-one.js`) to compare with what xev received. F13/F24 must come out as "refused" there, because Xvfb's keymap lacks them.
- **Ubuntu desktop VM:** `test/linux/proxmox-ubuntu-desktop-vm.sh`, run as root on a Proxmox host, creates an Ubuntu 24.04 VM from the cloud image, with GNOME on Xorg, automatic login, no screen lock, SSH by key and the test tools, then takes a `clean` snapshot. It uses Ubuntu's own kernel, so AppArmor's user namespace restriction applies, unlike in an LXC; that's what the `.deb` must be tested against.
- **Real tablet:** with USB debugging, `adb shell input tap X Y` taps and `adb exec-out screencap -p` captures the screen. `adb forward tcp:9333 localabstract:chrome_devtools_remote` exposes the tablet's Chrome to the DevTools Protocol, so the viewer page can be inspected (`document.elementFromPoint`, event listeners) like a desktop page.
- To drive the real desktop window (tabs, buttons, screenshots), start the app with `--remote-debugging-port=9223` and use the Chrome DevTools Protocol (`Runtime.evaluate`, `Page.captureScreenshot`).
- Every client a test opens is terminated afterwards, so a failing test can't leave `server.close()` waiting. The script runs with `--test-timeout=10000`.
- **Nothing may stay open after a file's tests.** `npm test` loads `test/leak-guard.js` into every test file: if the process is still alive 5 s after its tests, it prints what's open (`process.getActiveResourcesInfo()`, e.g. `TCPServerWrap` for a server, `FSEventWrap` for a watcher) and fails that file. Close servers, watchers and timers (or `unref()` them) in every test, failing ones included. It replaced `--test-force-exit`, which hid such leaks after one once kept the Windows CI job running for over 50 minutes.

Other notes:

- To see how the system names an app: "Detect app" in the apps editor, or `node -e "setTimeout(async () => console.log(await require('./focus').active()), 3000)"` and switch to that app within 3 seconds.
- The user's shards folder is shown in the app window. A new shard can be tested by copying it there without touching the project. For development, a directory link (junction/symlink) from that folder to the shard's working folder avoids copying; approve its keys once in the Shards tab, and again whenever it adds keys.
- If the tablet can't connect, check that the Windows Firewall allows Electron on private networks, that the network has no client isolation, and that you scanned the QR of the right interface. If only `libreshard.local` fails, the program also needs inbound UDP 5353 (a rule from Windows' own prompt covers TCP and UDP; the installer adds "LibreShard mDNS").
- If a virtual adapter shows up that shouldn't, add its name to the `VIRTUAL` regex in `main.js`. If a VPN isn't marked as one, add it to `VPN`.
- When launching Electron from a VS Code terminal, `ELECTRON_RUN_AS_NODE=1` may be set and makes Electron run as plain Node. Unset it (`env -u ELECTRON_RUN_AS_NODE npm start`).

### Building the installer

```bash
npm run dist
```

`electron-builder` builds the installer for the system it runs on: `LibreShard-Setup-<version>.exe` (NSIS) on Windows, a `.dmg` on macOS, and `LibreShard-<version>.AppImage` plus `libreshard_<version>_amd64.deb` on Linux. Installers land in `dist/`. Add `--publish never` when building by hand.

- **Packaged files:** `build.files` in `package.json`. If you add a new file or folder, **add it there** or it won't reach the installer. Dependencies (like `qrcode`) are included automatically. `active-win` is unpacked from the `.asar` (`asarUnpack`) so its native binary can load. `LICENSE`, `NOTICE` and `LICENSES/` are packaged; electron-builder adds Electron's and Chromium's license files.
- **No native rebuild** (`npmRebuild: false`): active-win and libnut ship N-API binaries that load in Electron as they are. Without it, electron-builder 26 tries to compile active-win and needs Visual Studio.
- **Electron Fuses** (`build.electronFuses`): `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `--inspect` are ignored by the packaged app, cookies are encrypted, only `app.asar` is loaded and its integrity is checked (Windows and macOS: a modified `app.asar` refuses to start, verified). `grantFileProtocolExtraPrivileges` stays at its default: the desktop window is a `file://` page inside the `.asar`, and without that fuse it fails with `ERR_FILE_NOT_FOUND`. Turning it off would need a custom protocol for the window.
- **Windows installer:** one-click, per user (`%LOCALAPPDATA%\Programs\libreshard`), no admin rights. `build/windows/installer.nsh` asks (Yes/No, English or Spanish by `$LANGUAGE`) whether to add Windows Firewall rules for LibreShard on **private** networks only: "LibreShard" (TCP, the server) and "LibreShard mDNS" (UDP 5353, for `mdns.js`); yes runs `netsh` through one UAC prompt (both commands in one `cmd /s /c`), and silent installs skip it. An install that finds "LibreShard" without "LibreShard mDNS" (accepted with 0.6.0 or earlier) asks for that one alone. Uninstalling removes both rules (UAC again) and the `.libreshard` extension, but not during updates (`${isUpdated}`). **Why a UDP rule:** Windows doesn't ask about a program that already has a rule, and with the TCP rule alone it drops inbound UDP: mDNS queries got through only for a few seconds after `mdns.js` sent its probes, then `libreshard.local` stopped answering (measured 2026-12-14 with a copy of the responder: no answer after 65 s with the TCP rule, answers with the UDP 5353 one). The file is UTF-8 **with BOM**: NSIS reads files without one as ANSI and the Spanish text breaks.
- **Linux:** `desktopName` (`libreshard.desktop`) plus `linux.syncDesktopName` make the window's `WM_CLASS` match the `.desktop` entry, so docks group it with its icon.
- **Releases:** pushing a tag `v<version>` (it must match `package.json`) runs `.github/workflows/release.yml`: tests and installers on Windows, Linux and macOS (macOS may fail without blocking), then a **draft** GitHub release with the installers, `SHA256SUMS.txt` and the CHANGELOG section. A maintainer publishes the draft by hand, as a pre-release while people try it and then as a release (the "Latest" one, the only kind the app's update check and the website offer). Becoming a release (`release: released`) runs `.github/workflows/website.yml`, which calls the Cloudflare Pages deploy hook (secret `WEBSITE_DEPLOY_HOOK`) so libreshard.com's download page picks up the new version. Without the secret it only warns. GitHub Actions are pinned by commit SHA. Code signing (SignPath) would slot in between the build and the draft.
- **CI:** `.github/workflows/ci.yml` runs `npm test` on Windows, Linux and macOS (macOS doesn't fail the run), `npm run test:linux`, and the DCO check on pull requests.
- **Testing a build without touching your data:** run `dist/win-unpacked/LibreShard.exe --user-data-dir=<test folder> --remote-debugging-port=9225`. Put a `config.json` with another port in the folder first, so it doesn't clash with a running LibreShard.

### Creating a new shard (recipe)

1. Copy `docs/shard-template` (or a bundled shard) to a folder of your own.
2. Change `id`, `name`, `icon`, `description` and `permissions.keys` in the manifest.
3. In the PC window, Shards → "Load in development…" and pick the folder. Edit `index.html` (keep the top-left corner free): the tablet reloads on every save.
4. For a bundled shard, add the folder to `shards/`, run `npm run shards:base` (it copies the shared files in) and add its id to `test/bundled-shards.test.js`. Bundled shards are read at startup, so restart the app.

## 8. Gotchas

- **nut-js:** the project uses the community fork `@nut-tree-fork/nut-js`, because the official package stopped shipping free binaries. Don't switch it to `@nut-tree/nut-js`.
- **Elevated games:** on Windows, a game running as administrator ignores keys simulated by a normal process, and nothing reports the failure. LibreShard must run as administrator too. Since 0.3 the server detects it (`focus/elevation.js`) and the tablet says so instead of tapping for nothing.
- **macOS:** needs the Accessibility permission for the app.
- **Wayland (Linux):** nut-js key simulation may not work; X11 (or an Xorg session) is what's supported.
- **F13–F24 on Linux:** many X keymaps have no F13–F24 (the keys send XF86Tools, XF86Launch5…). nut-js then hits an X error and Xlib **aborts the whole process**. The server refuses those keys when `keys.unavailable()` says so; never press keys around that check. Shards meant for Linux shouldn't rely on F13+.
- **Android Chrome's per-site zoom:** when the user zooms the viewer's site in Chrome (the magnifier in the address bar), elements fixed to the **bottom** end up outside the visible area. The live indicator (`#focusbar`) therefore sits at the top, and is hidden while a notice (`body.toasting`) or the paused strip is showing.
- **Android Chrome and overlays on the shard:** the shard iframe is out of process, and taps on an element drawn over it fall through to the shard unless that element has its own compositing layer. `#toast` and `#fab` have `will-change: transform` for that (found with a real tablet; a JS `.click()` doesn't show it). Any new overlay above the iframe needs the same. Once, the very first notice after loading the page still let a tap through; it didn't happen again in later tries, so keep an eye on it.
- **Linux packaging:**
  - The `.deb` needs `author` (with an email) or `linux.maintainer`, and `homepage`, or electron-builder refuses to build it. Building it needs `ar` (`binutils`).
  - The `.deb` recommends `x11-utils` and `x11-xserver-utils` (`build.deb.recommends`).
  - **Ubuntu 24.04+ (AppArmor):** creating a user namespace still works there, so electron-builder's default post-install check (`unshare --user true`) leaves `chrome-sandbox` without SUID, but the namespace gets no capabilities and Chromium aborts at start ("SUID sandbox helper … not configured correctly"). `build/linux/after-install.tpl` (set as `build.deb.afterInstall`) keeps electron-builder's default script and, where `/proc/sys/kernel/apparmor_restrict_unprivileged_userns` exists, installs `/etc/apparmor.d/libreshard` with `userns` for `/opt/LibreShard/libreshard`, as Ubuntu does for Chrome and VS Code. `after-remove.tpl` unloads and deletes it. Verified on a real Ubuntu 24.04 VM: without the profile the app aborts; with it, it starts with the normal sandbox. The templates use electron-builder macros (`${executable}`, `${sanitizedProductName}`); any other dollar-brace text in them breaks the build.
  - The `AppImage` needs FUSE (`/dev/fuse`). Containers such as LXC usually lack it; there, run it with `--appimage-extract-and-run`.
- **Linux packages:** nut-js needs `libxtst6`; active-win needs `xprop` and `xwininfo` (`x11-utils`); the F13+ check needs `xmodmap` (`x11-xserver-utils`).
- **Key names:** `keys.js` looks up `Key[name]` in nut-js's enum. If a key "doesn't exist", check its name in that version.
- **Config:** `<userData>/config.json` holds `port` and `allowPublicNetworks`. Deleting it restores the defaults on the next start.
- **Paired devices:** `<userData>/devices.json` holds token hashes. Deleting it (with the app closed) unpairs every device; they'll have to scan the QR again.
- **Public networks:** by default only private addresses can connect. Setting `allowPublicNetworks: true` in `config.json` lifts that; only do it behind a VPN or a firewall you trust.
- **Pairing codes rotate:** each code and QR works once and for 10 minutes. With two tablets, the second must scan the QR shown after the first one paired.
- **Port:** `7878` by default, changeable with `port` in `config.json` (1024–65535). If it's taken, the app shows a dialog and quits; there's no automatic fallback port, because paired tablets keep the old URL.
- **Single instance:** a second launch quits right away and focuses the first window. When testing, make sure no other LibreShard is running, or the new one will exit silently.
- **Testing close-to-tray:** `window.close()` from the page closes the contents directly and skips the window's `close` handler, so the app quits. Test with a real close (the X button, or `WM_CLOSE`).
- **Windows 11 Notepad:** `notepad.exe` is only a launcher; killing it leaves the real Notepad window open (and it restores the user's tabs). Close test windows gracefully (`CloseMainWindow`).
- **`replaceChildren(null)` inserts the text "null":** in `desktop/app.js`, use `fill()` (or `h()`), which skip null/false optional parts.
- **Desktop CSP:** the window forbids inline scripts and inline styles (no `style` attributes).
- **Viewer CSP:** the viewer forbids inline scripts. Put viewer code in `viewer/app.js`, never in a `<script>` block or an `onclick` attribute.
- **`ws` error events:** every server-side socket needs an `error` listener (see server.js), and so does the `WebSocketServer`. Without them, an oversized message or a listen error crashes the app.
- **Multiple IPs:** a PC usually has several interfaces (Wi-Fi, LAN, VPN, virtual adapters). That's why the window shows one QR per interface instead of guessing which one to use.
- **`user-select: none` on iOS:** the viewer disables text selection so long presses don't get in the way, and re-enables it only on `input`. If you remove it, the pairing code can no longer be typed in Safari.
- **URL hash:** it must contain only the shard id (lowercase letters, digits and hyphens). The viewer doesn't use other route formats.
- **Reserved corner:** the floating button covers a corner of the shard (top-left unless the device chose another); it's a dead zone for the shard's taps. `libreshard.css` moves the header's clear space to that corner (bottom corners put the header below the body). Shards with their own styles, panels saved before 0.6 (until saved again) and gallery shards with an older `libreshard.css` only keep the top-left one clear. The editor's preview always marks the top-left corner.
- **`active-win` is optional and native:** it's an `optionalDependency` (`active-win@8`; v9 is ESM-only). On Windows its install script downloads a prebuilt N-API binary (it works in Node and Electron alike). On Linux it installs (no binary needed) and uses `xprop`/`xwininfo`; verified under Xvfb by `npm run test:linux`. It needs the window to declare `_NET_WM_PID` and `WM_CLASS`, which normal apps do. Without it, `focus/` falls back to window titles.
- **npm install scripts:** npm 11 only runs install scripts approved in `allowScripts` in `package.json`. active-win is approved **for its exact version**: after upgrading it, run `npm install-scripts approve active-win` again or its binary won't download (it silently falls back to titles). Electron (since its 4x versions) has no install script: it downloads its binary the first time it runs (`npx electron`, `npm start`). `electron-winstaller` (Squirrel, unused) is denied.
- **npm audit:** what remains are build tools (electron-builder's chain), jimp's `file-type` (nut-js uses jimp for screen capture, which LibreShard never calls on outside files) and active-win's `node-gyp`/`tar`, which only run while installing. They're packaged (node-pre-gyp is needed at runtime to find active-win's binary), but never executed by the app.
- **Linux keyring prompt:** the panel loads a web page, which makes Chromium ask the desktop keyring for the key that encrypts its cookies. With automatic login GNOME then asks to create a keyring without naming the app. `main.js` passes `--password-store=basic` on Linux, since LibreShard keeps no secrets in Chromium's storage. Anything stored with `safeStorage` later (connector credentials, roadmap 0.8) would need the keyring back: revisit this then.
- **Linux session end:** when the session's D-Bus bus disappears while Chromium is still running, Chromium aborts on purpose ("D-Bus connection was disconnected. Aborting.", SIGTRAP) and Ubuntu records a crash report. Any Electron app with a tray icon hits it now and then; LibreShard did on every logout (Ubuntu 24.04, GNOME on Xorg and XFCE, 2026-11-12). No signal arrives first: `strace` showed the X connection and the bus dropping within ~15 ms and no SIGTERM, so signal handlers can't help. The session managers do announce the end on D-Bus a little earlier (GNOME `EndSession` ~340 ms before, XFCE's shutdown state ~140 ms before), and `linux-session.js` quits on that. Other desktops (KDE…) aren't covered yet. Testing it: GNOME in the Ubuntu VM with LibreShard in autostart, `gnome-session-quit --logout --no-prompt`, then `journalctl | grep FATAL:dbus` and `/var/crash`; XFCE in a throwaway `dbus-run-session xfce4-session` on Xvfb with `XDG_CURRENT_DESKTOP=XFCE` (what `startxfce4` sets) and `xfce4-session-logout --logout`.
- **Title-based detection:** without `active-win`, only the window title is known, which can contain misleading text (a browser tab with "Photoshop" in the title). The apps editor then hides "Pick from open apps" and text rules match the title.
- **macOS and Wayland:** on macOS, reading the active window may need the Screen Recording permission, and on Wayland it may not work. In both cases, shards with apps are blocked (fail closed) until it's fixed or the user picks "In any app" in the apps editor.
- **`mask-image` and `localStorage` in shards:** the iframe has no `allow-same-origin`, so its origin is opaque. `localStorage` throws (wrap it in `try`), and `mask-image` with a file from the shard may fail because it's requested with CORS; embed those masks as `data:` (as the external Star Citizen MFD shard does in its `icons.css`). `<img>` and `background-image` work with local files.
- **Combos in nut-js:** don't use `keyboard.pressKey(mod, key)` with several keys. nut-js sends modifiers as libnut "flags", which send RCtrl as the left Ctrl, and `releaseKey` reverses the order on its own, so reversing it again left the main key pressed. `server.js` presses and releases each key separately (`makeTyper`).
- **Press duration:** `press` holds the key for `TAP_MS` (60 ms, in `server.js`). At 0 ms, press and release arrived together and games that read the keyboard once per frame (Star Citizen) didn't see the key. For the game's "hold" actions use `data-hold`, which lasts as long as the finger is on it.
- **Game shards with unbound actions:** the `SC MFD` shard (separate repository, [libreshard/libreshard-sc-mfd](https://github.com/libreshard/libreshard-sc-mfd), a game-specific shard kept out of the installer; it uses no game artwork: its icons are its own and its themes are CSS) maps each button to a game action (`layout.js`) and uses `tools/build-profile.js` to generate a control profile that binds the actions without a default key, plus the manifest's `permissions.keys`. It's the pattern to follow for other games with importable profiles.
- **100 ms cache:** if you switch apps and tap within that window, it may be evaluated against the previous app.
- **Two fingers in a shard:** a second finger's tap fires no `click` (only the primary pointer does); `shard-api.js` presses `[data-key]` on that pointer's `pointerup` instead. And `touch-action: manipulation` still allows pinch zoom, which cancels both pointers when a second finger lands: shard buttons need `touch-action: none` (the base styles set it on `.lp-btn`). Both were only visible with real multi-touch; CDP touch events reproduce them (in `Input.dispatchTouchEvent`, `touchEnd` lists the points that lift, not the ones that stay).
- **Win+L can't be injected on Windows:** the lock is handled by the logon process, which ignores synthetic input; the L arrives as a letter. Other Win combos (Win+D, Win+Tab, Ctrl+Win+arrows, Win+Shift+S) work.
- **Shortcuts taken by other programs:** a program that registers a global hotkey (`RegisterHotKey`) swallows that combo for everyone. On the development PC Ctrl+Shift+M/O/E were taken (probably AMD Software), so Teams' mute, camera and share shortcuts never arrived. To check a combo, try registering it: error 1409 means it's taken.
- **GNOME and Shift+Alt+F keys:** mutter matches Shift+Alt+F2/F4/F6/F7/F8/F10 as its Alt+F bindings (run, **close window**, cycle, move, resize, maximize). XFCE matches exact modifiers. Check combos for Linux with `xev` on both desktops before using them.
- **Global hotkeys and the foreground app:** Discord and OBS react to injected combos with another app in front, but Discord ignores its keybinds while its own settings are open. When testing this, make sure the "other app" really has the focus: a closed window means nothing was typed.
- **Numpad and Num Lock:** with Num Lock off, injected `numpad0`–`numpad9` and `numpaddot` act as navigation keys on Windows and X11; operators and `numpadenter` don't change.
- **F11 in VS Code** steps into a function only while debugging; otherwise it toggles full screen.

## 9. Roadmap

The maintainer plans the work in local notes (`docs/plans/`, not published). The list below is the public roadmap, grouped by the version it's aimed at. Versions and their contents can still move. Where to work is in parentheses.

**0.2: full screen and the "This PC" panel** (released 2026-11-04)

- Shards open full screen from the menu, and touch screens on the PC get a panel that never takes the focus. The website refreshes by itself when a version is published.

**0.3: robustness and trust** (released 2026-11-12)

- A log on disk and a "Report a bug" button with diagnostics, an About section, a notice when a new version is out (the app's only outgoing connection, can be turned off), and backups of settings and shards. The tablet warns when the app in front runs as administrator and offers to reload after the PC updates; no device can type into LibreShard itself; Linux quits cleanly when the session ends; the CI no longer needs `--test-force-exit`.

**0.4: shards without code** (released 2026-11-14)

- A panel editor in its own window (a grid with pages; buttons that press, hold, repeat, toggle or change page; LibreShard icons, emoji or the user's images; themes and look settings; a preview drawn with the tablet's code), import of Stream Deck profiles into it, export of any installed shard as a `.libreshard` file, and a guide to making a shard with an AI assistant.

**0.5: shard ecosystem and sustainability** (released 2026-11-15)

- A community gallery (the reviewed `libreshard/shards` repository, listed in the app and on libreshard.com), installing from a web address and from `libreshard://` links, notices when an installed shard has a new version, `license` and `url` in the manifest, paid shards listed with a link to their shop (no DRM), shard files served only to paired devices, a guide to selling a shard, and ways to support the project. In 0.5.2, French and Brazilian Portuguese (translated by AI), and OBS Studio (now Stream Control) and Image editing moved from the app to the gallery.

**0.6: tablet experience** (released 2026-12-14)

- A smarter menu (recent shards, search, and categories from a new `tags` field in the manifest), a floating button in any corner, larger or fading (`Shard.corner` tells shards which one), switching shards with the app in front (per tablet, and for the This PC panel from the PC's settings), a start shard and vibration per tablet, and a fixed address: `libreshard.local`, answered over mDNS by LibreShard itself, with its own QR first in the Connect tab, a way to move tablets paired by IP to it, and shards still loaded from the PC's IP. HTTPS with a local certificate was tested and moved to research; an orientation lock was dropped, since Android ignores it on tablets.

**0.7: more capable shards** (next)

Planned for 1.1 until 2026-12-16; moved before 1.0 because with keys alone LibreShard is a hotkey pad, and macros, "Open" and live state are what people use most in similar products. It ships in two steps: 0.7.0 with everything that acts when a button is pressed, and 0.7.1 with what reads or adjusts the PC.

0.7.0:

- **Actions instead of keys:** a shard declares named actions, each with a default key (per system, and on Linux per desktop such as GNOME or XFCE, when needed). On the PC, the user assigns each action to keys, a macro, "Open" or a sound. Each shard gets an Actions window with conflict warnings: two actions on the same keys, system shortcuts and, on Windows, shortcuts another program already took. It replaces the per-system and per-program key sets that shards build by hand today, and fixes shortcuts taken by other programs. The tablet only names the action, never a key, path or target. `data-key` keeps working.
- **Macros:** a sequence of keys, waits and text, with limits on steps and duration, stopped by the pause and when the allowed app leaves the foreground.
- **"Open"** (an installed app, a file, a folder or a web page): the target is picked only on the PC, from the list of installed apps or a file dialog, and opened without arguments. The install review says which actions open something the user chooses.
- **Soundboard ("Sound"):** plays on the PC a sound the user added there (copied into the app, up to 100 MB in all), through the audio output they pick (with a virtual audio cable, into the microphone too). The pause stops what's playing. Backups can include the sounds.
- **Gestures on a button:** long press and double tap, each with its own action. Only a button with a double tap waits a moment before its single tap.
- **All of it in the shard editor:** every button becomes an action the user can reassign, so a shared shard can be adapted on another PC and "Open" or a sound never puts a path in it. Macro, "Open" and sound buttons, gestures, and widgets that need no permission: clock, timer, stopwatch and counter.
- **Stream Deck import** brings Text, Open, Website, multi actions, multi-key hotkeys and Key Logic as macros, "Open" actions and gestures, confirming each target on the PC (today those buttons arrive with no action).
- The bundled Discord, Desktop, Video calls and Development shards, and the gallery's Stream Control, Image editing and Star Citizen MFD, move to actions.

0.7.1:

- **Live data for shards:** the master volume, what's playing (with artwork), CPU and RAM use, and the name of the app in front (never window titles). A shard only receives what it declares in `permissions.state`, shown at install time, through `Shard.onState(cb)`. Reading the volume and what's playing is tested first on Windows and Linux; if what's playing can't be read well without new dependencies, it moves to 0.8.
- **Actions with a value:** an action can take a number in a range or one value from a list, checked by the server, so a slider can set the master volume. MIDI and OBS targets come in 0.8.
- **In the editor:** sliders, and labels and buttons that show live data (a toggle that follows the real state).
- **Mouse and scroll:** a bundled Touchpad shard and scroll areas in any shard, with their own permission shown at install time, blocked over LibreShard for every device and stopped by the pause.

**0.8: connectors**

Planned for 1.2 until 2026-12-16. Integrations with other programs through their APIs, with live state on the buttons (the record button turns red while OBS records). It builds on the actions, actions with a value and live data of 0.7.

- **Pilot: a built-in OBS integration** (scenes, sources, recording and streaming, and their state), to validate the design.
- **Third-party connectors, sandboxed:** they run on the PC in a hidden Chromium process without Node or file access, can only reach the hosts they declare, and are installed and configured only on the PC. Credentials never leave their connector. Running code with full access (like other products' plugins) is ruled out.
- **Capabilities lent to connectors:** TCP, UDP and OSC sockets only to the hosts they declare, and reading a file or folder the user picks on the PC (game logs such as Elite Dangerous's `Status.json`). Each one is shown at install time. Native SDKs, shared memory and USB stay out.
- More built-in integrations: per-app volume, switching the audio device, muting the system microphone, locking the PC, GPU.
- **MIDI output** (built in): notes and control changes to a virtual MIDI port, as actions (a slider sends a control change), with its own permission shown at install time. It reaches DAWs, lighting, Resolume and Voicemeeter through its MIDI mapping.
- A generic "HTTP request" connector for webhooks (Home Assistant, n8n, Node-RED…), with the URLs set only on the PC.
- **Discord** (research): whether its local RPC works with a Discord application the user creates, for mute and deafen with their state on the buttons. If not, Discord stays on keys.
- Connector actions and state in the shard editor (the active scene, recording).
- New principles in §6 before any of this ships.

**0.9: one tablet, several PCs**

For people who stream with two PCs (one to play, one to stream), a common setup. It was a research item until 2026-12-16 and gets designed before committing to tasks: pairing with several PCs, which PC each shard comes from, how they show in the menu, and what happens to the pause, the per-app limit and automatic switching, since each PC only knows its own app in front.

**1.0: first stable version**

- No big new features: a full security review against §6 (connectors above all), testing on every supported platform and on real tablets, complete docs, and fixes for what 0.3–0.9 bring up.
- From 1.0 on, the shard format (actions, live data and connector permissions included), the `shard-api.js` API, the connector format and the protocol don't break without moving to 2.0.
- **Signed Windows builds** (SignPath) and then **automatic updates** (`electron-updater` with GitHub Releases), replacing the 0.3 new version notice. Signing depends on SignPath approving the project.

**1.1: importing from other apps** (tentative)

Evaluated after 1.0. Import profiles from Touch Portal and Macro Deck into the shard editor, as with Stream Deck: what can't come over stays as a button with no action, with a summary. It comes after 0.7 and 0.8 so imported buttons can be macros, "Open" actions, sounds and OBS actions, not only keys. Both formats still have to be checked with real exports.

**Research, no version yet**

- macOS from experimental to supported (permissions, signing and notarization).
- Wayland: key injection (libei or the RemoteDesktop portal) and foreground app detection.
- **Optional HTTPS with a local certificate**, which would allow installing the viewer as a PWA (`manifest.webmanifest` and icons already exist) and use `navigator.wakeLock`. Tested for 0.6 and left out (2026-12-14, Android 13, Chrome 159): the tablet only trusts a certificate the user installs as a CA, and Chrome ignored that CA's name constraints. A CA limited to `.local` names and private IPs still validated certificates for `localhost` and `127.0.0.1`, which OpenSSL rejects, so in practice it is an unrestricted CA whose key would live on the PC. A self-signed server certificate (`CA:FALSE`) installed the same way is not trusted at all. Installing takes about 8 steps in Settings plus the screen lock. With a trusted certificate the viewer is a secure context and Chrome offers to install it. A lead to explore: a CA per PC whose private key is deleted right after it signs the server certificate (for `libreshard[-N].local` only), so nobody can sign with it; it still needs the user to trust that the key is gone, and a reinstall on every renewal. iPad is untested.
- A free-form panel editor, like a slide editor: elements placed anywhere instead of on a grid, as a second mode of the 0.4 editor. After 1.0, and more useful thanks to 0.7's live data and macros. Panel pages already say which layout they use, so it can be added without breaking existing panels.

## 10. Design decisions (so they aren't undone by accident)

- **Electron + JavaScript:** the same language for the app and the shards, and a single codebase to build installers for Windows, Mac and Linux.
- **Tablet as a browser, no app of its own:** works on iPad, Android or any device with a browser, and there's no mobile app to publish or maintain.
- **Shards in iframes with `sandbox` and CSP:** lets the community write HTML/CSS/JS freely without giving it access to the PC or the network.
- **Validation in the agent:** the list of allowed keys is declared in the manifest and enforced by the server.
- **Full-screen shards with a menu:** replaced the first version, which showed every shard at once in a grid of small cells.
- **One QR per network interface:** a tablet can't probe IPs until it reaches the PC, so every plausible one is shown and the user scans whichever works.
- **A fixed name answered by LibreShard itself, with its own QR first and the IP ones below:** the system's `<pc-name>.local` doesn't reach Android, and a small responder of our own (`mdns.js`, no dependency) does. The IP QRs stay because some tablets can't resolve `.local` at all, or come over a VPN.
- **Hash as the route:** simple, works with the Back button and needs no server logic.
- **Allowed apps per shard, validated on the PC and failing closed:** avoids firing shortcuts into the wrong app. Detection goes through providers: `active-win` (program and executable) when available, window titles otherwise.
- **Rules by executable:** picking a program saves its executable, which is exact and doesn't depend on window titles or translated program names. Text rules remain for manifests and for systems that only know titles.
- **"Allow here too" uses what the PC detected:** the tablet can only say yes to the last block of that shard within a minute; it can never name a program itself.
- **`up` is never blocked:** releasing a key is always safe and avoids stuck keys if the foreground app changed in the middle of a held press.
- **User rules replace the manifest:** the user overrides the shard's author, and can extend it to other apps or remove the restriction without editing the shard.
- **No automatic fallback port:** paired tablets keep the URL with the port, so silently moving to another port would break them. The user changes it on purpose.
- **Injectable keyboard and focus in `startServer`:** lets the tests run the real server without typing on the developer's keyboard.
- **Pairing instead of a PIN:** a permanent PIN had to be stored, travelled in every QR and couldn't be revoked per device. Short-lived codes plus per-device tokens remove the stored secret (only hashes) and make revocation possible.
- **Approvals saved per shard:** reading permissions from the manifest on every start meant anyone who could edit a file could add keys silently. Now the user approves exactly the keys shown in the review.
- **Native dialogs for destructive or security questions** (unpair, uninstall, confirm a device): they can't be faked or clicked by page content.
- **First shard id wins:** the user can no longer override a bundled shard by reusing its id; to customize one, copy it with a new id.

## 11. Conventions for anyone changing the code

- Plain JavaScript with CommonJS (`require`) in the agent and framework-free JS in the viewer, with no transpiling or bundler. Keep it simple.
- Minimal dependencies: today only `express`, `ws`, `qrcode`, `yauzl` (zip reading with entry-by-entry control, chosen over `adm-zip`, which loads everything in memory and had zip-slip bugs) and `nut-js`. Justify any addition. Tests use `node:test`, with no test framework.
- Comments in English. All UI text through `t()` and `i18n/*.json` (English and Spanish always, same keys; French and Portuguese are completed before each release); viewer keys start with `viewer.`.
- Run `npm run test:linux` after touching keys, focus detection or anything platform-specific.
- The bundled shards must work with `data-key`, `data-hold`, `data-action` or `data-action-hold` (shard.js may only fill them in from settings), to show off the declarative mode. They take no third-party material (logos, images, licensed fonts): icons come from `shard-base/icons.js`.
- Any change to the WebSocket protocol, the manifest format or the shard rules must update sections 4 and 5 of this file.
- Run `npm test` before considering a change done, and add tests for new server behavior.
- Before accepting a new feature, check that it doesn't weaken any of the principles in section 6.
- New files are Apache-2.0 (no per-file header needed). Files in `shard-base/` and `docs/shard-template/` are MIT-0 and keep their `SPDX-License-Identifier: MIT-0` line. Commits carry a DCO sign-off (`git commit -s`).
- Public docs (README, SECURITY, CONTRIBUTING, docs/shards.md, CHANGELOG) are in English; `README.es.md` mirrors the README. Add user-visible changes to `CHANGELOG.md` under "Unreleased".
