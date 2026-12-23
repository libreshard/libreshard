# Changelog

All notable changes to LibreShard are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.8.2] - 2026-12-22

LibreShard controls more of the PC on its own: a program's volume, the sound output, the
microphone, locking the PC, the GPU in live data, MIDI for music and lighting software, and
mute and deafen in Discord. Connectors now have their own gallery, where each one's code is read
before it's listed, and a guide for making them.

### The PC's sound

- **A program's volume.** In the Actions window, **System…** lets a slider set the volume of a
  single program (Spotify, a game, Discord) besides the master volume. The slider follows the
  program's volume, and the tablet says so when that program isn't playing anything.
- **Switch the output.** A button can send the sound to other speakers or headphones. It lights
  up while that output is in use, and the tablet says so when the output isn't connected.
- **Mute the microphone.** A button can mute and unmute the PC's microphone, and it lights up
  while the microphone is muted. A shard can make this a default, which the review shows like a key.
- Works on Windows, and on Linux with PulseAudio or PipeWire. Nothing runs while LibreShard is
  paused or while a shard limited to some programs is blocked.
- **In the shard editor**, an action can do **System**, and a slider can set a program's
  volume. Buttons for the microphone or an output light up for them by default, and **Lights up
  when** offers "Its action is on". A program or an output is picked on each PC, so a shared
  panel leaves it out and the other PC picks its own.
- For shard makers: `{ "builtin": "mic-mute" }` as a default, and `Shard.onState` gives
  `v.actions` with each of these actions' state, with no permission. Panels use
  `"state": { "action": true }`. These need LibreShard 0.8.2.

### MIDI

- **Send MIDI from a button or a slider.** **MIDI…** in the Actions window (and **MIDI** in the
  shard editor) makes an action send a note, a control change (CC) or a program change, to a
  music program, lighting or video software. A note plays while the button is held; a slider
  sends a CC from 0 to 127.
- On Windows, pick the port in Settings → MIDI: create one in MIDI Settings (Windows MIDI
  Services) or with loopMIDI. On Linux, LibreShard has its own port, "LibreShard", to connect
  your program to.
- A shard can bring MIDI as its default (a shard for a DAW), which the review shows like a key:
  `{ "midi": { "type": "note", "channel": 10, "number": 36 } }`. Needs LibreShard 0.8.2.

### Connector gallery

- **Explore the gallery** in the Connectors tab lists connectors whose code a maintainer read.
  Before downloading anything you see where each one connects, whether it reads files you pick,
  its code and its author's GitHub account. Installing goes through the usual connector review,
  and LibreShard only installs the exact file that was reviewed.
- Connectors installed from the gallery tell you when it has a new version, like shards.
- Web pages can link to a connector's entry with `libreshard://install?connector=<id>`; LibreShard
  asks before downloading it.
- For authors: a guide to writing connectors (`docs/connectors.md`), and how to publish one in the
  gallery from your own GitHub account.

### Discord

- **Mute and deafen in Discord.** **System…** can make a button mute or deafen you in Discord,
  and the button lights up while you are, even when you change it in Discord itself.
- Discord only allows this to an application of your own: Settings → Discord has a link to a
  step-by-step guide to make one in Discord's Developer Portal, which takes a few minutes, once.
  Paste its ID and secret, press **Authorize** and accept in Discord. LibreShard renews its access
  by itself and connects again whenever Discord opens.
- The secret and the access stay encrypted on the PC. LibreShard only connects to `discord.com`
  to get and renew that access.
- A shard can bring them as defaults: `{ "builtin": "discord-mute" }` and
  `{ "builtin": "discord-deafen" }`, with their state in `v.actions`. Needs LibreShard 0.8.2.

### Lock and GPU

- **Lock the PC.** **System…** can also make a button lock the PC (Windows, and Linux with
  GNOME, KDE, XFCE and other desktops that have a screen locker). A shard can make it a default
  with `{ "builtin": "lock" }`, which the review shows like a key.
- **GPU use.** Live data from the PC now has the graphics card's use next to CPU and RAM
  (`system.gpu`), and panels can show it with `{gpu}`. On Windows it's read like Task Manager
  does; on Linux, only AMD and NVIDIA cards give it. These need LibreShard 0.8.2.

### Connectors

- A connector can publish up to 250 state values, instead of 100, so the Star Citizen connector
  can share everything the game's telemetry sends.

## [0.8.1] - 2026-12-21

Connectors reach further: TCP, UDP and OSC sockets, files you pick on the PC, and gRPC. The free
[Star Citizen connector](https://github.com/libreshard/sc-connector) uses them, and with it the
SC MFD 4.0 in the gallery shows your ship's state and runs game actions without key bindings.

### Connectors

- **TCP, UDP and OSC.** Besides web requests and WebSockets, a connector can open a TCP or UDP
  socket, so it can talk to audio mixers, Bitfocus Companion, lighting and video gear, or a game's
  API. Its manifest lists them in `connect` like the rest (`udp://192.168.1.20:10023`,
  `tcp://{host}:{port}`), the review shows them, and LibreShard only opens them to those places,
  with the same checks. A UDP socket can send and receive OSC messages and bundles, which
  LibreShard encodes and checks for it. For connector authors: `Connector.socket(url, { osc })`,
  and `minAppVersion` 0.8.1.
- **gRPC.** A connector can call a gRPC service, such as a game's telemetry API: one answer, or
  a stream of them. Its manifest lists it in `connect` like the rest (`grpc://127.0.0.1:2942`, or
  `grpcs://` with TLS), the review shows it, and LibreShard makes the calls only there, with the
  same checks. LibreShard knows nothing about the messages: the connector brings its own schema.
  For connector authors: `Connector.grpc.unary` and `Connector.grpc.stream`.
- **Reading files.** A connector can ask to read a file or a folder, such as the folder where a
  game writes its log, and you choose which one in a dialog on the PC (in its settings). It reads
  only that, by name, without knowing where it is; it never writes, never follows a link and never
  reaches anything outside it. The review and the update review list what it asks to read. For
  connector authors: `files` in the manifest and `Connector.files.read`, `list` and `watch`.
- An example connector for authors, `docs/connector-examples/elite-dangerous/` (MIT-0): it lights
  buttons with the ship's state in Elite Dangerous (landing gear, lights, hardpoints…) and shows
  fuel, cargo and the current system, from the game's journal folder.
- A connector's details now show the port the user set for a destination whose setting has a
  hyphen in its name (`{osc-port}`), instead of the placeholder.

## [0.8.0] - 2026-12-21

Connectors: shards can control other apps and show their state. OBS Studio comes with
LibreShard, an action can send a web request, and the editor makes buttons that light up while
OBS records or a scene is active.

### Connectors

- **Connectors, the base of 0.8.** A connector is a small program that runs on the PC and talks to
  another app (OBS, for example) for your shards: it offers actions and publishes state. It comes as
  a `.libreshard` file with `"type": "connector"` and is installed only on the PC, from a file or a
  web address.
- **Isolated, with no network of its own.** Each connector runs in a hidden, sandboxed page with no
  access to your files. LibreShard opens every connection for it, only to the destinations its
  manifest declares or the address you type in its settings, checked when connecting and on every
  redirect, and never to LibreShard itself.
- **A review before installing** that shows where it connects (the internet apart), its actions,
  what it publishes and which passwords it keeps; an update shows what it adds.
- **A Connectors tab** in the PC window: status (connected, not connected, error), settings
  (addresses, and passwords that are never shown again after saving), enable, restart, uninstall,
  and details with what it publishes now, its log and a **Try** button for each action.
- A connector that hangs or crashes is restarted, waiting longer each time; after five failures in a
  row it stays stopped until you restart it.
- For connector authors: `window.Connector` (settings, actions, state, status, `fetch`, WebSockets,
  its own saved data, log). See [CONTEXT.md](CONTEXT.md#3-project-structure) until the authors'
  guide arrives.
- **OBS Studio, the first connector, comes with LibreShard** (off until you turn it on in the
  Connectors tab). It works with OBS 28 or newer through OBS's WebSocket server (in OBS: Tools →
  WebSocket Server Settings; copy its password into the connector's settings), on this PC or
  another one. Actions: recording (with pause), streaming, virtual camera, replay buffer, switching
  scenes, studio mode and transitions, showing or hiding a source, muting an audio source and its
  volume, and a screenshot of the scene. Shards can follow its state: recording, streaming, the
  active scene and the scenes, muted sources, recording time and stats. When OBS is closed it keeps
  trying, and shards see it as not connected.

### Shards

- **Shards use connectors.** Any action of a shard can go to a connector's action: in its
  **Actions** window, **Connector…** picks the connector, the action and what it needs (the source to
  mute, from the connector's current list) or, for a button, the value it sets (the scene it picks).
  It works whatever app is in front, but not while LibreShard is paused, and the tablet says why when
  it fails.
- A shard can come with connector actions as defaults (approved like keys) and read what a connector
  publishes (`permissions.connectors`, shown in the review and approved there): `Shard.state()`
  gives `connectors` and `connectorStatus`. A `value` action with `"options": true` takes a text,
  one of a connector's lists (`Shard.set('scene', 'Gaming')`), and a slider's number is mapped onto
  the connector's range. An action whose connector is missing or off does nothing, and the PC says
  which connector it needs. See [docs/shards.md](docs/shards.md#using-connectors).
- **Web request: one more thing an action can do.** In a shard's **Actions** window, **Web
  request…** sends a request when the button is tapped (GET, POST or PUT, with headers and a body):
  a webhook in Home Assistant, n8n, Node-RED or IFTTT. **Try** sends it from the PC first. Only
  whether it worked counts; the tablet only sees the name you give it, and says so when it fails
  (with the server's status). A header marked **Secret** (a token) is kept encrypted on the PC and
  never goes into backups. Redirects are only followed to the same server, at most once a second
  per action, and never while LibreShard is paused. Backups list web requests apart, like what
  actions open, and restore them only if you tick it.

### Shard editor

- **Connectors in the editor.** An action can go to a connector's action (**Connector** next to
  Keys, Macro, Open and Sound): OBS's record, a scene, muting a source. What it acts on (the source,
  the input) is picked from the connector's current lists and belongs to this PC: on another PC it's
  picked in the shard's Actions window. A slider can set a connector's value (an input's volume).
- **Buttons that light up with what a connector publishes.** "Lights up when" makes a button lit
  while OBS records, or while a scene is the active one (set by default for a button that picks a
  scene); a toggle follows the state and runs the action that changes it.
- **Texts that show it**: `{obs.scene}`, `{obs.stats.fps}`. A shard that uses any of this needs
  LibreShard 0.8.0 and asks for the connectors whose state it shows.

### App

- Chromium inside LibreShard no longer looks up names on the network (only `localhost`), which
  closes a way a connector's page could leak data through DNS. The check for new versions now
  connects through Node instead of Chromium.

## [0.7.2] - 2026-12-20

Shards can follow and adjust the PC: show its volume, what's playing and more, set the volume
with a slider, and move the mouse. Each press can also make a short sound.

### Shards

- **Sound on tap.** Each press can make a short sound to confirm it: on the PC, on the tablet or
  nowhere (the default). Choose it in **Settings → Sound on tap**, with three built-in sounds or one
  of your own, and its volume. On the PC it plays once the press is accepted, through the sounds'
  output; on the tablet it plays at once. A shard can have its own in its **Actions** window, and a
  button made in the shard editor its own too. A long press and a double tap sound different, a
  repeating button only sounds on its first press, and nothing sounds while LibreShard is paused.
- **Live data for shards.** A shard can show the PC's volume, what's playing (title, artist and
  cover), CPU and RAM use, and the name of the app in front, on Windows and Linux. It only gets what
  its manifest asks for (`permissions.state`) and you approve when installing it, and never a
  window's title; the review lists it under **Can see**. The PC only reads it while such a shard is
  open on a tablet. For shard authors: `Shard.state()` and `Shard.onState(cb)`, in
  [docs/shards.md](docs/shards.md#live-data-from-the-pc).
- **Sliders and live text in the shard editor.** A new **Slider** button sets the PC's master
  volume as you slide it, and follows the volume when it changes on the PC. A button's text can show
  live data: `{volume}`, `{cpu}`, `{ram}`, `{media.title}`, `{media.artist}` and `{app}`. Shards
  with either need LibreShard 0.7.2.
- **Value actions.** For shard authors: an action of kind `value` takes a number from the tablet,
  `Shard.set(id, value)` or `<input type="range" data-action-value="id">`, within its `min`, `max`
  and `step`. Its target is set on the PC; for now, the master volume on Windows and Linux. The PC
  checks each value and applies only the latest one, and pausing LibreShard stops it.
- **New Touchpad shard.** Move the PC's mouse with one finger, tap to click, scroll with two
  fingers or the strip on the side, and tap with two fingers to right-click. Left and Right buttons
  hold while pressed, to drag. Its settings choose the pointer speed and the scrolling direction.
- **Mouse for shards.** For shard authors: with `"permissions": { "pointer": true }` a shard can
  move the mouse, click and scroll (`Shard.pointer`, or `data-scroll` with no JavaScript), on
  Windows and Linux (X11), in [docs/shards.md](docs/shards.md#mouse-and-scroll). The review shows it
  and you approve it like keys. A shard's click never lands on LibreShard's own windows or dialogs.

## [0.7.1] - 2026-12-20

### Fixed

- **Macro text is typed exactly.** A macro's text step typed only plain ASCII right: on Windows it
  dropped letters like ñ, accents, € and emoji, and on Linux it also lost the Shift of symbols
  ("!" came out as "1"). Text is now typed character by character, whatever the keyboard layout.
  If the PC can't type it, the macro stops there and the tablet says so.

## [0.7.0] - 2026-12-20

Buttons do more than press keys: each one runs an action you set on the PC, which can be keys, a
macro, something to open or a sound.

### Shards

- **Actions: keys you pick on the PC.** A shard can declare named actions ("Mute", "Push to talk")
  with a suggested key per system, and per Linux desktop. On the PC, **Actions** on the shard's card
  lists them by group. For each one you can press the key you want, choose it from a list (for keys
  your keyboard lacks), remove it, or go back to the suggested one. The window warns about two actions
  on the same key, system shortcuts and, on Windows, shortcuts another program already took. The
  tablet only names the action, so a change works at once, with nothing to approve. Suggested keys
  go through the install review like any other key, and a new version that changes one asks again.
  An action with no key tells you so on the tablet instead of pressing anything.
- **Macros.** **Macro…** in the Actions window turns an action into a list of steps: keys, waits and
  text to type, run one after another with a single tap (up to 50 steps, 10 s of waiting, 500
  characters). A shard can also suggest one as an action's default, and the install review shows
  its steps. A macro stops if you pause LibreShard or another app comes to the front, and only one
  runs at a time per tablet.
- **Open.** **Open…** in the Actions window sets an action to open a program (from the list of
  installed ones, with a search), a file, a folder or a web page on the PC. What it opens is only
  picked on the PC and opens as if you clicked it; the tablet only sees its name, and says so if
  it's no longer there. A shard can mark an action as meant to open something, and the install review
  says you choose what. Importing a backup restores what actions open only if you tick it.
- **Sounds.** Add sounds in **Settings → Sounds** (mp3, wav or ogg, up to 5 MB and 30 s each, 100 MB in
  all) and set any action to play one with **Sound…** in the Actions window: a soundboard on the
  tablet. Choose where they play, such as a virtual audio cable to be heard in a call, and each
  sound's volume. Tapping again starts a sound over, up to four play at once, and pausing LibreShard
  silences them. A backup can include the sounds (a box, ticked by default, when you export).
- **Long press and double tap.** A shard's button can do something else when held for half a second
  or tapped twice (`data-long-key`, `data-double-key` and their `-action` forms). The tablet vibrates
  when a long press is recognized.
- **The bundled Discord, Desktop, Video calls and VS Code shards use actions**, so you can change any
  of their keys on the PC: to match the keybinds you already have in Discord, a shortcut you changed
  in VS Code, or a Linux desktop other than GNOME and XFCE. Discord and Desktop no longer have a
  "Key set" or "System" setting: each action starts with the usual key for your system and desktop.
  If you had picked another key set or system there, set those keys once in **Actions**.
  Discord's setup sheet sends the key you set. A button whose action has no key (such as Show
  desktop on GNOME) looks dimmed and says so; you can give it one.
- **Shards made in the editor use actions.** Each button runs a named action, so **Actions** on the
  shard's card changes any button's keys without opening the editor. In the editor, a button's action
  takes its name from the button's text unless you give it another, and several buttons can share
  one. An action can press keys, run a macro, open something or play a sound, with the same pickers
  as the Actions window, and a **Tap** button can run other actions on a long press and a double
  tap. What an action opens or plays stays on your PC: exporting or sharing the shard never carries
  it. An action that opens something or plays a sound can also be left unassigned, to pick later in
  **Actions**. A shard made with an earlier version opens as before and is converted when you save
  it; from then on it needs LibreShard 0.7.0 or newer.
- **Widgets in the editor:** a clock (24 or 12 hours, with or without seconds), a timer, a
  stopwatch and a counter. Tap a timer or stopwatch to start or pause it and hold it to reset; at
  zero a timer vibrates and blinks until you tap it. A counter adds its step on a tap and, on a long
  press, subtracts one step or resets, as you choose. They work on the tablet alone, need no
  permission, and each tablet remembers where they were, even after reloading the page.
- **Stream Deck import brings more over.** Text, key sequences and Multi Actions become macros (a
  Multi Action's parts a macro can't do, such as opening something, are left out and marked).
  Key Logic's double and long presses become the button's double tap and long press. Open and
  Website become actions that open the same program, file, folder or address: the import's summary
  lists each one to use or leave unassigned, and one that isn't on this PC starts unassigned.
- For authors: `actions` in the manifest, `data-action` and `data-action-hold` in the HTML, and
  `Shard.action()`, `Shard.actionDown()`, `Shard.actionUp()`, `Shard.actions()` and
  `Shard.onActions()` in JavaScript (see "Actions" in `docs/shards.md`), and `Shard.vibrate()` to
  make the tablet vibrate for something a shard does on its own, such as an alarm.

### App

- **Backups** keep the keys and macros you picked for actions, and their summary lists each one
  (flagging system shortcuts) before anything is applied. Older versions ignore them.

## [0.6.3] - 2026-12-17

### Tablet viewer

- **Swipe between pages** in shards made with the editor: on the tablet (and on the This PC panel
  with a touch screen), swipe left for the next page and right for the previous one. It stops at
  the first and last pages, and the page tabs and **Back** buttons keep working. Swiping never
  presses the button you start on. Hold and repeat buttons are the exception: they act as soon as
  you touch them, so a swipe that starts on one doesn't change pages. A second finger cancels the
  swipe, so holding one button while tapping another still works. Shards made before 0.6.3 get it
  the next time they're saved in the editor (someone else's shard, as a copy), since each one
  carries its own copy of the code that draws it.

## [0.6.2] - 2026-12-14

### Fixed

- **A tablet no longer forgets its pairing when another LibreShard answers at its address.** If
  another PC took `libreshard.local` while yours was off, a tablet that reached it lost its
  pairing and had to pair again. Now it says another LibreShard answered, keeps its pairing and
  reconnects by itself when its own PC is back (or pairs with the new one if you scan its QR or
  type its code). Both the tablet's page and the PC it reaches need LibreShard 0.6.2; a tablet
  learns its PC's identity the next time it connects to it.

## [0.6.1] - 2026-12-14

### Fixed

- **`libreshard.local` on Windows:** with the firewall rule the installer offers, the fixed address
  stopped answering about a minute after LibreShard started, because that rule only let the
  server's connections in, not the tablets' name lookups. The installer now offers a second rule
  for those (UDP port 5353, private networks only), and an update that finds the old rule alone
  offers to add it. Rules created by Windows' own prompt already allowed both.

## [0.6.0] - 2026-12-14

### Tablet viewer

- **Switch shards with the app on the PC** (in **This device**, off by default): when you move to
  another app on the PC, the tablet opens the shard made for it (one whose apps include it). If the
  open shard is already one of them it stays; otherwise the first one in the menu opens, so
  favorites win. Nothing changes when no shard is made for the app, and the switch waits while you
  hold a key or have the floating menu open. A shard you pick by hand stays until you change apps
  again. The **This PC** panel has the same option in **Settings** on the PC.
- **A smarter menu:** with 5 or more shards, a **Recent** row shows the last ones opened on that
  tablet. With 9 or more, a search box (it ignores accents, and looks in names, descriptions,
  authors, apps and categories) and category chips appear.
- **Floating button settings** in **This device** (the gear in the menu): put the button in any
  corner, make it larger, or let it fade when it isn't in use (after 3 seconds it's barely
  visible, but it stays in the same place and a tap there still opens it). The bundled shards keep
  the chosen corner clear by themselves; other shards may only keep the top-left one clear, and
  the setting says so.
- **A start shard per tablet** (in **This device**): open a chosen shard instead of the menu when the
  page loads, for a tablet that's always used for the same thing.
- **Vibrate on each press** can now be turned off per device. It stays on by default, and the
  option only shows where the browser can vibrate.

### App

- **A fixed address for the tablets:** the Connect tab's first QR opens
  `http://libreshard.local:7878`, which keeps working when the PC's IP changes, so it's worth
  bookmarking. To pair by hand, open that address in the tablet's browser and type the code.
  LibreShard answers that name itself (Windows' own `<pc-name>.local` doesn't reach Android
  tablets). If another PC on the network already uses it, the name becomes `libreshard-2.local`.
  The QRs by IP stay below it, for tablets that can't open `.local` addresses (Android 11 and
  older, among others) or that connect over a VPN.
- **Move a tablet to the fixed address:** a tablet that paired with a QR (by the PC's IP) gets a
  notice in its menu, and a button in **This device**, to switch to `libreshard.local`. It first
  checks that the tablet can reach that name, then moves it as the same device, with its settings,
  recent shards and the shards' saved data. The old address stops working on that tablet and
  links to the new one. Opened by that name, the tablet still loads shards from the PC's current
  IP: on Android, looking a `.local` name up again after a pause took about a second and a half
  per shard.

### Shards

- **Categories:** a shard can name up to 3 in its manifest (`tags`, the same list the gallery
  uses), and the shard editor has checkboxes for them. The tablet's menu filters by them and the
  shard's card on the PC shows them. The bundled shards have theirs.
- `Shard.corner` (`'tl'`, `'tr'`, `'bl'` or `'br'`) and `Shard.cornerSize` (in px) say which corner
  the floating button covers on this tablet. The shared `libreshard.css` follows them by itself
  (header, help sheet and close button), so shards built on the template only need its new copy.

## [0.5.3] - 2026-11-18

### App

- **Symbols on keyboards other than US (Windows):** keys such as `[`, `]` or `=` now arrive as
  themselves on layouts where they need Shift or AltGr (checked with Spanish, Latin America).
  Before, LibreShard pressed the right key without its Shift: on a Latin American keyboard
  `[` and `]` typed `{` and `}` (so Krita's brush size buttons did nothing) and Ctrl+= became Ctrl+0,
  which zooms to fit in Photoshop instead of zooming in. Keys that need nothing extra, and US
  keyboards, work as before.

## [0.5.2] - 2026-11-18

### App

- **French and Brazilian Portuguese:** the PC window, the tablet and the bundled shards are now
  also in French and in Brazilian Portuguese (Portugal gets it too), following the system language
  or the one chosen in Settings. Both were translated by AI and haven't been reviewed by a native
  speaker yet: Settings says so, with a **Suggest a fix** button that opens a short form.
- **OBS Studio and Image editing moved to the gallery:** they no longer come with LibreShard, and
  live with the project's other shards in
  [libreshard/gallery-shards](https://github.com/libreshard/gallery-shards). The OBS one is now
  called **Stream Control**. If you used LibreShard before, the PC window tells you once and offers
  to install each one again with a button, through the gallery's usual review; your settings,
  favorite, place in the menu and app rules come back with it. "No, thanks" stops the notice.
- The help of the Desktop, Numpad and Video calls shards in Spanish now names them as the Shards
  tab shows them.

## [0.5.1] - 2026-11-18

### App

- **Editing someone else's shard makes a copy:** a shard you got from the gallery, a web address or
  a file now says **Edit a copy** on its card, and the editor says so as it opens. **Save as copy**
  creates a new shard of yours, with "(copy)" after its name and the original's author and license;
  from then on it saves in place. The original stays as it was, with its settings, favorite and
  place in the menu, and keeps getting its updates. Before, saving changed the original itself: the
  gallery could then call it up to date when it wasn't, or replace your changes when you updated it.
  Shards you made in the editor save in place as before, and backups now remember where each shard
  came from.

## [0.5.0] - 2026-11-15

### App

- **Gallery:** "Explore the gallery" in the Shards tab lists shards reviewed for LibreShard, with
  search and categories, their keys, apps and license, and whether they're free or paid, installed,
  or have a newer version. Installing downloads the file its author published and only goes ahead if
  it's exactly the file that was reviewed, then shows the usual review. Paid shards open their
  author's shop. A web page can also link to an entry (`libreshard://install?gallery=<id>`). Shards
  are published through the [libreshard/shards](https://github.com/libreshard/shards) repository.
- **New versions of your shards:** the daily check for new versions also reads the gallery's list
  when you have shards installed (the same setting turns it off). A shard from the gallery, or the
  same shard by the same author installed from its file, shows "Version x available" on its card:
  **Update** downloads the reviewed file and shows what changed first, and a paid one links to its
  author's shop. A shard taken out of the gallery says so. Nothing updates by itself.
- **Install from a web address:** "Install from URL…" in the Shards tab downloads a `.libreshard` or
  `.zip` from an `https://` address and shows the usual review, with the server it came from. Only
  servers on the internet: LibreShard refuses addresses on your own network (checking where it
  really connects), and stops at 50 MB or 60 seconds. The shard's card remembers where it came from.
  It only connects when you ask.
- **Install links:** a web page can offer a shard with a `libreshard://install?url=…` link. LibreShard
  asks before downloading ("A web page wants to install a shard from …"), then shows the usual
  review; nothing is installed without both. Works where LibreShard was installed with its
  installer or `.deb` (not the AppImage).
- **License and page of a shard:** a shard's manifest can say its license (`"license": "MIT"`, as
  an SPDX identifier) and its page (`"url"`, https only). The install review and the shard's card
  show the license, and a "Shard's page" button opens the page. Nothing of it reaches the tablet.
- **Support LibreShard:** a section in About links to the ways to support the project (Ko-fi and
  GitHub Sponsors). After two weeks of real use, the PC window asks once, never on the tablet; either
  answer turns it off for good. The count stays on your PC.
- **A tidier Shards tab:** the gallery and "New shard" lead as two large buttons, and the rest is
  grouped, with icons, into "Install a shard" and "For shard authors".
- **Shards are only shown to paired devices:** the list of your shards and their files were
  served to any device on your network; now only to paired ones. Each tablet gets a session token
  when it signs in, kept while it's connected and for 10 minutes after (a short disconnection
  doesn't interrupt the open shard), and gone at once when you unpair it.

### Project

- **The gallery's repository,** [libreshard/shards](https://github.com/libreshard/shards): one reviewed
  entry per shard, checks that compare each entry with its file, and a review policy. libreshard.com
  shows the gallery at [/gallery/](https://libreshard.com/gallery/).
- **Selling your shard:** a new guide, [docs/selling-shards.md](docs/selling-shards.md), on what
  LibreShard does and doesn't do for paid shards (no copy protection, and why), a personal-use
  license to start from, packaging, shops, and listing a paid shard in the gallery.
- The repository has a "Sponsor" button, and the README a "Support LibreShard" section.

## [0.4.1] - 2026-11-15

### App

- The editor makes shards, so it says so: **New shard** (was "New panel"), the **Shard editor**, and
  an **Editor** badge on the cards of shards made with it. "Panel" now only names This PC's touch
  panel. Shards made in 0.4.0 keep working as they are.
- A button imported from a Stream Deck profile without an action no longer keeps saying why
  once you give it one: the note goes away when you choose what it does.
- Backups and exported shards carry the date they were made. Before, zip tools showed every file
  in them as dated 1980-00-00.

## [0.4.0] - 2026-11-14

### App

- **Panel editor:** make your own panel without writing code. **New panel** in the Shards tab
  opens it in its own window: a grid (up to 24×24) with pages, where each button presses a key,
  holds it, repeats it while held, toggles between two keys, opens another page or just shows
  text, and can span several cells. Give it a text, one of LibreShard's icons or an emoji, and
  colors. Keys are captured from the keyboard or picked from a list (for Win, media keys and F13 to
  F24), with the same warnings as the install review. A combo can hold several keys, pressed in
  order: Alt + Num 1 + Num 6 + Num 4 types ñ with a Windows Alt code. The preview draws the panel exactly as the
  tablet will, in landscape, portrait or phone size, and warns about buttons too small for a
  finger. Saving installs it like any shard, with its keys approved, and tablets showing it reload.
  **Edit** on a panel's card opens it again, also for panels made on another PC.
- **Images on panel buttons:** in the panel editor, a button's icon can now be your own image (PNG,
  JPEG, WebP or a GIF's first frame). It's shrunk to 288 px and saved again as PNG, so nothing but
  the pixels ends up in the panel, and its text goes over it. A button can also have a
  **background image** that covers it (up to 640 px), under its icon and text; pressing it lays the
  pressed color over the image.
- **Panel looks:** the panel editor's new **Look** tab has five themes (LibreShard, Light, High
  contrast, OLED black and Key pad) and settings over them: the background (a color, a gradient or
  an image you can darken), the buttons' corners, border, fill, shadow, colors and how images sit
  in them, the page tabs (with their own colors for the selected page), the spacing, and the text's color, size and font.
  **Back to the theme** drops your changes, and the editor warns when text and buttons are hard to tell apart.
- **Import a Stream Deck profile:** "Import Stream Deck profile…" in the Shards tab (or dropping a
  `.streamDeckProfile` file on the window) turns a profile exported from the Stream Deck app into
  a panel and opens it in the editor, unsaved. Pages, folders, labels (with their place, size and
  color) and images come along, and so do hotkeys, hotkey switches, media keys and page buttons.
  What can't be imported (plugin actions, typing text, opening programs, multi actions, key
  sequences, Stop) keeps its label and image without an action, marked ✕ with the reason in its
  note; Mac shortcuts become Ctrl and are marked ? to check. A summary says how many buttons work.
  The profile stays on your PC.
- **Export a shard:** "Export…" on the card of any shard you installed (panels included) saves it
  as a `.libreshard` file to share; a double click opens it in LibreShard on another PC. Hidden
  files and links are left out, and a panel with images from a Stream Deck profile asks first.
- **Make a shard with an AI assistant:** a new guide, [docs/ai-assistant.md](docs/ai-assistant.md),
  explains when the panel editor is enough, what to give an assistant (the shard guide and the
  template), a prompt to start with, how to try the result with "Load in development…" and which
  keys to check before approving them. The Shards tab links to it ("Something more than a grid of
  buttons?").
- Installing a new version of a shard you already have keeps it where it was: favorite, place in
  the menu, turned off and its settings. Before, they went back to the defaults.

### Project

- The README shows the panel editor, the Stream Deck import, exporting and the AI assistant guide.

## [0.3.0] - 2026-11-12

### App

- **New version notice:** once a day LibreShard asks GitHub which release is the latest and, if it's
  newer, shows a notice with a link to the download page (it never installs anything by itself).
  It sends nothing about you or your devices, and can be turned off in Settings, where "Check now"
  and the result sit too. Versions still being tested (pre-releases) aren't announced.
- **Backup** (Settings): export your settings, app rules, shard order and settings, and the shards
  you installed to one file, and import it on another PC. Importing shows what would change first
  (security settings highlighted), and every shard goes through the usual key review again. Paired
  devices and key approvals are never included.
- **About** at the end of Settings: version, license and links to the website, the source code and
  the security policy.
- **Report a bug** (Settings): copies the diagnostics and opens the bug report form on GitHub with
  your version and system filled in; paste the diagnostics in the last field and read them before
  sending. **Copy diagnostics** and **Open logs folder** sit next to it. The diagnostics hold the
  versions, settings, shards and the last lines of the log, never device names or network
  addresses.
- LibreShard keeps a log on the PC, `logs/libreshard.log` in its data folder (rotated, 3 MB at
  most), to help with bug reports. It records what the app did and what went wrong, never keys
  typed, window titles, device names or network addresses.
- **Apps running as administrator (Windows):** Windows silently drops keys sent to them unless
  LibreShard runs as administrator too. Now the tablet says so ("… runs as administrator") instead
  of tapping for nothing. Apps LibreShard can't inspect, such as some anti-cheats, work as before.
  The diagnostics also say whether LibreShard itself runs as administrator.
- The **This PC** panel now stays on top of other windows by default. Only new installs change:
  if you already used 0.2, your setting stays as it was (turn it on in Settings).
- **Linux:** logging out with LibreShard running no longer makes it crash (Ubuntu showed a crash
  report, and keys held from a tablet weren't released). On GNOME and XFCE, LibreShard now notices
  the session ending and quits first.
- With "Confirm new devices" on, the question on the PC now closes by itself when the tablet stops
  waiting or after 60 s. Before, it stayed open and answering it did nothing.
- A shard install that stops halfway (a zip over the size limit, for example) no longer leaves a
  temporary folder behind on macOS.

### Tablet viewer

- When LibreShard is updated on the PC while a tablet keeps the page open, the tablet says so and
  offers **Reload** (it never reloads by itself). This works from 0.3 on: a tablet showing the 0.2
  page needs one manual reload.
- The **This device** sheet (the gear in the menu) shows the LibreShard version, and is now
  available on every device, iPhone included.

### Security

- No device types into LibreShard's own window anymore. Before, only the This PC panel was stopped
  while LibreShard was in front, so a tablet with Tab and Enter approved could press buttons in its
  window or dialogs. Now every tablet gets the "LibreShard is in front" notice instead.
- The check for new versions is LibreShard's first connection outside your network. It's described
  in SECURITY.md (Privacy) and can be turned off.
- The PC answers at most 1000 HTTP requests per minute from each address (the viewer and shard
  files); past that it replies 429 until the minute is over. Keys over the WebSocket aren't
  affected.
- The script injected into shards ignores replies whose id it isn't waiting for.

### Project

- Each version is published first as a pre-release while people try it, and becomes a release
  afterwards. The app and libreshard.com only offer releases.
- A bug report form on GitHub, and private reporting for security problems.
- Code of conduct (Contributor Covenant 3.0), with reports to conduct@libreshard.com.
- Signed Windows builds and automatic updates move to 1.0.

## [0.2.0] - 2026-11-04

### App

- **This PC** panel, for touch screens on the PC: a card next to the QR codes opens the shards in a
  window that never takes the focus, so the keys still go to the app in front. It remembers where
  it was left and can stay on top. It signs in as a "This PC" device, without a code, and only from
  this machine. While LibreShard itself is in front, its taps press nothing and it says so.
- On Linux the panel has its own title bar to move it, a corner to resize it and a close button
  (the desktop can't manage a window that never takes the focus there), and always stays on top.
- The "Open on this PC" button (the viewer in the system browser) is gone: the browser takes the
  focus, so the keys landed in it.

### Tablet viewer

- Picking a shard from the menu opens it full screen. A gear in the menu header opens "This
  device", where each tablet can turn that off.

### Project

- Website at [libreshard.com](https://libreshard.com), with the downloads for each system. Security
  reports go to security@libreshard.com.
- The README shows the roadmap.

## [0.1.0] - 2026-11-03

First public release.

### App

- Desktop window with four tabs: Connect (one QR per network and a pairing code), Devices, Shards and
  Settings, plus a Pause button that stops every keypress at once.
- Tray icon, "keep running in the tray when closed" and "open at login".
- English and Spanish, following the system language (or chosen in Settings).
- Windows and Linux (X11) supported; macOS experimental.

### Pairing and security

- Each tablet pairs once with a single-use code or QR (valid for 10 minutes) and gets its own
  token; the PC stores only its hash. Devices can be renamed and unpaired one by one, and new
  devices can require confirmation on the PC.
- Only private networks by default, allowed hostnames only (DNS rebinding protection), `Origin`
  check on the WebSocket, rate-limited pairing, and limits on message size, rate and held keys.
- Every key is released when the app quits.

### Shards

- Install from a `.zip`, a `.libreshard` file or a folder (drag and drop or buttons), with a
  review screen that shows every key, flags system shortcuts and shows what changed on updates.
- Keys only work if they're declared in the manifest **and** approved on the PC.
- Hot reload, enable/disable, uninstall, favorites and menu order (set on the PC).
- Per-shard settings defined in the manifest and edited on the PC, with live updates.
- Development mode: link a folder and the tablet reloads on every save.
- "Only in these apps": a visual editor that picks programs by executable, "Detect app", and
  "Allow here too" from the tablet.
- Live indicator on the tablet when the shard's app isn't in front.
- Eight bundled shards: Media, Numpad, Image editing, Video calls, Desktop, Discord, OBS Studio and
  VS Code.

### Packaging

- Windows installer per user (no administrator rights), with an optional firewall rule for private
  networks only.
- Linux `.deb` (with an AppArmor profile for Ubuntu 24.04 and newer) and AppImage.
- Electron Fuses: no `ELECTRON_RUN_AS_NODE`, no inspector flags, and `app.asar` integrity checks.

[Unreleased]: https://github.com/libreshard/libreshard/compare/v0.8.2...HEAD
[0.8.2]: https://github.com/libreshard/libreshard/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/libreshard/libreshard/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/libreshard/libreshard/compare/v0.7.2...v0.8.0
[0.7.2]: https://github.com/libreshard/libreshard/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/libreshard/libreshard/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/libreshard/libreshard/compare/v0.6.3...v0.7.0
[0.6.3]: https://github.com/libreshard/libreshard/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/libreshard/libreshard/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/libreshard/libreshard/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/libreshard/libreshard/compare/v0.5.3...v0.6.0
[0.5.3]: https://github.com/libreshard/libreshard/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/libreshard/libreshard/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/libreshard/libreshard/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/libreshard/libreshard/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/libreshard/libreshard/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/libreshard/libreshard/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/libreshard/libreshard/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/libreshard/libreshard/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/libreshard/libreshard/releases/tag/v0.1.0
