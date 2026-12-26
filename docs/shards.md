# Writing shards

A **shard** is a panel for the tablet: a folder with HTML, CSS and JavaScript plus a
`manifest.json` that lists the keys it may press. If you can build a web page, you can build a
shard. Nothing is compiled and LibreShard's code doesn't change.

This guide covers everything a shard author needs. The quickest start is the
[template](shard-template/): copy it and follow its README. Don't write code? An AI assistant can
write a shard from this guide and the template: see [Make a shard with an AI assistant](ai-assistant.md).

- [The smallest shard](#the-smallest-shard)
- [Trying it while you edit](#trying-it-while-you-edit)
- [manifest.json](#manifestjson)
- [Buttons and the Shard API](#buttons-and-the-shard-api)
- [Keys](#keys)
- [Limiting a shard to certain apps](#limiting-a-shard-to-certain-apps)
- [Settings the user changes on the PC](#settings-the-user-changes-on-the-pc)
- [Languages](#languages)
- [Design rules](#design-rules)
- [What a shard can't do](#what-a-shard-cant-do)
- [Sharing your shard](#sharing-your-shard)
- [Shards made in the editor](#shards-made-in-the-editor)

## The smallest shard

Two files in a folder:

**manifest.json**

```json
{
  "id": "my-shard",
  "name": "My shard",
  "author": "Your name",
  "version": "1.0.0",
  "icon": "⭐",
  "description": "One line for the tablet's menu",
  "permissions": { "keys": ["ctrl+c", "ctrl+v", "shift"] }
}
```

**index.html**

```html
<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<body style="padding-top: 64px">
  <button data-key="ctrl+c">Copy</button>
  <button data-key="ctrl+v">Paste</button>
  <button data-hold="shift">Shift</button>
</body>
```

LibreShard injects its script into every shard, so `data-key` and `data-hold` work without any
JavaScript of your own.

## Trying it while you edit

In the LibreShard window on the PC, open **Shards → Load in development…** and pick your folder.
LibreShard links the folder instead of copying it:

- Every time you save a file, tablets showing the shard reload it.
- Changing `manifest.json` reloads its declaration. New keys need your approval again.
- The shard shows an "In development" badge on the PC.

To debug, open `http://localhost:7878/` in the PC's browser, type the code shown in the Connect tab
and use the developer tools on the shard's iframe.

## manifest.json

| Field | Required | What it does |
|---|---|---|
| `id` | yes | Lowercase letters, digits and hyphens. Unique; it's also the URL hash. Pick something specific (`acme-photo-tools`, not `photo`). |
| `name` | yes | Shown in the menu and in the floating button's panel (up to 60 characters). |
| `permissions.keys` | yes, unless the shard only uses `actions` | The closed list of combos the shard may press (up to 300). Nothing else is ever typed. |
| `actions` | no | Named actions whose key the user picks on the PC (see [below](#actions-keys-the-user-picks)). Needs LibreShard 0.7. |
| `permissions.state` | no | Live data the shard may read: `volume`, `media`, `system`, `app` (see [below](#live-data-from-the-pc)). Needs LibreShard 0.7.2. |
| `permissions.pointer` | no | `true` to move the PC's mouse, click and scroll (see [below](#mouse-and-scroll)). Needs LibreShard 0.7.2. |
| `author` | no | Shown on the menu card. |
| `version` | no | Informational; shown when the user updates the shard. |
| `icon` | no | An emoji or a letter. Without it, the name's initial is used. |
| `description` | no | One line for the menu card. |
| `apps` | no | Programs the shard is meant for (see [below](#limiting-a-shard-to-certain-apps)). |
| `tags` | no | Up to 3 categories for the tablet's menu, which can filter by them: `games`, `streaming`, `creative`, `video`, `audio`, `office`, `development`, `desktop`, `accessibility` or `other`. Others are ignored (needs LibreShard 0.6; older versions ignore the field). Use the same ones as your gallery entry. |
| `settings` | no | Settings the user changes on the PC (see [below](#settings-the-user-changes-on-the-pc)). |
| `license` | no | Your shard's license as an [SPDX identifier](https://spdx.org/licenses/): `MIT`, `GPL-3.0-or-later`, `CC-BY-4.0`, or `LicenseRef-Proprietary` for your own terms. Shown on the PC before installing and on the shard's card. |
| `url` | no | The shard's page (its repository, your shop): `https://` only. The PC shows a "Shard's page" button. |
| `minAppVersion` | no | The oldest LibreShard the shard works with, such as `"0.1.0"`. Older versions skip it with an explanation. Set it if you publish your shard. |

The manifest is validated when it loads. Unknown fields are dropped, text is trimmed to its limit,
and a shard with a bad `id`, wrong types or unknown keys is rejected. The PC window lists rejected
shards with the reason.

## Buttons and the Shard API

### Declarative (no JavaScript)

```html
<button data-key="ctrl+s">Save</button>                <!-- one press per tap -->
<button data-hold="space">Hand tool</button>           <!-- held while the finger is on it -->
<button data-key="volup" data-repeat>Vol +</button>    <!-- repeats while held (every 100 ms) -->
<button data-key="rbracket" data-repeat="150">Brush +</button> <!-- every 150 ms (50–1000) -->
<button data-key="ctrl+z" data-long-key="ctrl+shift+z">Undo</button> <!-- held 500 ms: redo instead -->
<button data-key="f5" data-double-key="ctrl+f5">Reload</button> <!-- two taps within 250 ms -->
```

- `data-hold` captures the pointer, so the key is released even if the finger slides off the button.
- Tapping a `data-key` button while another finger holds a `data-hold` button works (Alt + Tab).
- Give buttons `touch-action: none`, or a second finger landing can start a pinch zoom that cancels
  both touches.
- **Sound on tap** (LibreShard 0.7.2): the user can have each press make a short sound, on the PC or
  on the tablet. A button can choose its own with `data-tap-sound="none|tap|click|soft"` (for example
  `none` on a button that already plays a sound), and `Shard.press`, `Shard.hold`, `Shard.action` and
  `Shard.actionDown` take `{ tapSound: 'click' }` as a second argument. Whether it sounds, and where, is
  always the user's choice on the PC.
- **Gestures** (LibreShard 0.7.0): `data-long-key` / `data-long-action` press something else when the
  finger stays 500 ms on the button (the tablet vibrates then, and the tap isn't pressed), and
  `data-double-key` / `data-double-action` when it's tapped twice within 250 ms. A button may have
  only gestures. A button with a double tap waits 250 ms before its single tap, so use it where that
  delay doesn't matter. They're ignored on `data-hold`, `data-action-hold` and `data-repeat` buttons,
  with a warning in the console. Keys in `data-long-key` and `data-double-key` go in
  `permissions.keys` like any other, and older versions of LibreShard ignore the gestures.

### From JavaScript

`window.Shard` exists from `DOMContentLoaded` on (the script is injected after yours):

```js
document.addEventListener('DOMContentLoaded', async () => {
  Shard.press('f5');            // press and release
  Shard.hold('shift');          // hold…
  Shard.release('shift');       // …and release

  // Data the shard keeps on this tablet (an object, up to 64 KB as JSON)
  const saved = (await Shard.load()) || {};
  Shard.save({ ...saved, lastPage: 2 });

  // Settings the user chose on the PC, and live changes
  const cfg = await Shard.settings();
  Shard.onSettings((values) => { /* re-render */ });

  // Live data from the PC, if the manifest asks for it (since 0.7.2; see "Live data from the PC")
  Shard.onState((v) => { /* v.volume, v.media, v.system, v.app */ });

  // The PC's system and the language
  if (Shard.platform === 'linux') { /* 'windows', 'linux', 'mac' */ }
  console.log(Shard.lang);

  // The corner the floating button covers on this tablet, and how much room to leave there
  console.log(Shard.corner, Shard.cornerSize); // 'tl', 'tr', 'bl' or 'br'; 64 (76 if it's large)

  // A pulse on the tablet, for something your shard does on its own (since 0.7.0): a tap's, a long
  // press's (both only if the user leaves "Vibrate on press" on), or an alarm (at most one every 3 s)
  Shard.vibrate();              // or Shard.vibrate('long'), Shard.vibrate('alarm')
});
```

The iframe has no `localStorage` (it throws, because the shard's origin is opaque): use
`Shard.save()` / `Shard.load()` instead.

## Keys

Combos are written in lowercase with `+` between keys: `ctrl+shift+p`, `alt+tab`, `numpad5`.

| Group | Names |
|---|---|
| Letters and digits | `a`–`z`, `0`–`9` |
| Function keys | `f1`–`f24` |
| Modifiers | `ctrl`, `shift`, `alt` (left; also `lctrl`, `lshift`, `lalt`), `rctrl`, `rshift`, `ralt`, `win` / `meta` / `cmd` |
| Editing and navigation | `enter`, `esc`, `tab`, `space`, `backspace`, `delete`, `insert`, `home`, `end`, `pageup`, `pagedown`, `up`, `down`, `left`, `right` |
| Punctuation | `comma`, `period`, `minus`, `equal`, `grave`, `slash`, `backslash`, `semicolon`, `apostrophe`, `lbracket`, `rbracket` |
| Numpad | `numpad0`–`numpad9`, `numpadplus`, `numpadminus`, `numpadmul`, `numpaddiv`, `numpaddot`, `numpadenter`, `numlock` |
| Media and others | `mute`, `volup`, `voldown`, `playpause`, `next`, `prev`, `print` (or `printscreen`) |

Things worth knowing:

- **Linux and F13–F24:** many Linux keyboard maps have no F13–F24. LibreShard refuses those keys
  there (the tablet shows a notice) instead of pressing something else. Shards meant for Linux
  shouldn't rely on them.
- **Numpad digits** only type digits with Num Lock on; otherwise Windows and X11 treat them as
  navigation keys.
- **Win + L** can't be injected on Windows (the lock screen ignores synthetic input).
- **Symbols depend on the layout.** On Windows and Linux a letter or symbol is pressed as "the key
  that types it" on the PC's current keyboard layout: `minus` presses the key that types `-`,
  wherever it is. Characters without a name above (ñ, ´) can't be pressed directly.
- **A combo can hold several keys** after the modifiers: they go down in the order written and come
  up the other way round. `alt+numpad1+numpad6+numpad4` is a Windows Alt code (it types ñ). A key
  can't appear twice in one combo, and a combo is at most 64 characters.
- **Global shortcuts** registered by another program swallow that combo for everyone.
- When you declare system combos (`win+…`, `ctrl+alt+…`, `alt+f4`), the install review shows them in
  red. A shard that has system combos *and* can type text gets a prominent warning. Declare only what
  you use.

## Actions: keys the user picks

A `data-key` button presses the combo you wrote, on every PC. That's fine for Copy or Undo, but not
for a program where each user sets their own shortcuts (Discord, OBS, a game) or where the key
differs by desktop. For those, declare **actions** (LibreShard 0.7): the button names the action and
the user decides on the PC which key it presses.

```json
"actions": [
  { "id": "mute", "label": { "en": "Mute", "es": "Silenciar" },
    "default": { "windows": "ctrl+shift+f13", "linux": "ctrl+shift+f1" } },
  { "id": "shot", "label": "Screenshot",
    "default": { "windows": "win+shift+s", "gnome": "print", "xfce": "shift+print", "mac": null } },
  { "id": "teams-mic", "group": "Microsoft Teams", "label": "Microphone", "default": "ctrl+shift+m" },
  { "id": "boost", "label": "Afterburner" },
  { "id": "music", "label": "Music player", "kind": "open" },
  { "id": "horn", "label": "Air horn", "kind": "sound" },
  { "id": "vol", "label": "Volume", "kind": "value", "default": { "builtin": "volume" } },
  { "id": "mic", "label": "Mute microphone", "default": { "builtin": "mic-mute" } },
  { "id": "kick", "label": "Kick", "default": { "midi": { "type": "note", "channel": 10, "number": 36 } } },
  { "id": "sign", "label": "Signature",
    "default": { "macro": [ { "keys": "ctrl+end" }, { "wait": 100 }, { "text": "Regards, Ana" } ] } }
]
```

```html
<button data-action="mute">Mute</button>             <!-- one press per tap -->
<button data-action-hold="talk">Push to talk</button> <!-- held while the finger is on it -->
<button data-action="zoom-in" data-repeat>+</button>  <!-- repeats while held -->
<input type="range" data-action-value="vol">          <!-- a value action: each move sends the value -->
```

```js
Shard.action('mute');                 // press and release
Shard.actionDown('talk'); Shard.actionUp('talk');
const keys = await Shard.actions();   // { mute: { keys: 'ctrl+shift+f13' }, sign: { macro: true }, music: { open: 'Spotify' }, lights: { http: 'Lights' }, horn: { sound: true }, boost: null, … }
Shard.onActions((keys) => { /* show the keys on the buttons, dim the ones with none */ });
Shard.set('vol', 40);                 // a value action (since 0.7.2)
```

- `id`: lowercase letters, digits and `- _ . /` (up to 80; not starting with `.` or `/`), unique.
  Games can use their own action names (`spaceship_power/v_power_toggle`). Up to 300 actions.
- `label` and `group`: a text or one per language. The PC groups the Actions window and the install
  review by `group`; use one group per program when a shard covers several.
- `default` (optional): a combo or a macro, or one per system (`windows`, `linux`, `mac`) and per Linux desktop
  (`gnome`, `kde`, `xfce`, `cinnamon`, `mate`, `lxqt`, `budgie`; it wins over `linux`). `null` means
  "no key there". Without a default for the PC's system, the action starts with no key and the
  tablet says so when it's tapped.
- **A macro** is a list of steps run one after another: `{ "keys": "ctrl+a" }`, `{ "wait": 100 }`
  (10–5000 ms) and `{ "text": "…" }` (one line). Up to 50 steps, 10 s of waiting and 500 characters
  of text. A tap runs it once (`data-action-hold` too: there's nothing to hold), one at a time; it
  stops if the user pauses LibreShard or another app comes to the front. The tablet only learns that
  an action is a macro, never its steps. A `text` step types the characters themselves (accents,
  symbols, emoji), whatever the PC's keyboard layout; games that read the keyboard directly may
  ignore typed text, so use `keys` steps for game controls.
- **`"kind": "open"`** marks an action meant to open something on the PC: a program, a file, a folder
  or a web page. It can't have a `default`, since a shard never names a path or an address: the user
  picks the target on the PC (**Open…** in the Actions window), and the install review says the action
  opens what the user chooses. Any action can be set to open something, whatever its kind; `kind`
  only tells the user what it's meant for. A tap opens it once (at most once a second), without
  arguments; it works while LibreShard is in front, but not while it's paused or while a shard limited
  to some apps is blocked. The tablet only learns the name (`{ open: 'Spotify' }`); if it's gone, the
  tablet says so.
- **`"kind": "sound"`** marks an action meant to play a sound on the PC (a soundboard). It can't have
  a `default` either: the user adds sounds to LibreShard on the PC (mp3, wav or ogg, up to 5 MB and
  30 s each) and picks one with **Sound…** in the Actions window. Each tap plays it from the start,
  through the output chosen in the PC's settings; pausing LibreShard silences it. The tablet only
  learns that the action plays a sound (`{ sound: true }`).
- **`"kind": "value"`** (LibreShard 0.7.2) takes a number instead of a tap: a slider, a knob.
  Send it with `Shard.set(id, value)` or an `<input type="range" data-action-value="id">`; both
  send at most one value every 50 ms per action, always ending with the last one. `min`, `max` and
  `step` (0, 100 and 1 when left out) say which values it takes: the PC ignores any other. It never
  presses keys: its target is one of the PC's own, chosen in the Actions window or as the
  `default`, which can only be `{ "builtin": "volume" }`, the master volume (Windows and Linux; the
  range is mapped onto 0–100 %). The PC applies only the latest value of each action, not while
  LibreShard is paused or a shard limited to some apps is blocked. The tablet learns the target
  (`{ builtin: 'volume' }`); to show the volume as it changes, ask for `volume` in
  `permissions.state`. Older versions reject a manifest with a `value` action: set `minAppVersion`
  to `"0.7.2"`.
- **The PC's audio** (LibreShard 0.8.2). In the Actions window, **System…** sends an action to the
  PC's sound instead of a key: a `value` action can set one program's volume (Spotify, a game,
  Discord) besides the master volume, and any other action can mute or unmute the microphone or
  switch the sound to another output (headphones, speakers), lock the PC, or mute or deafen the
  user in Discord (once Discord is set up in the PC's settings: [how](discord.md)). Programs and
  outputs belong to each PC, so the user picks them there; the only ones a manifest can set as a
  `default` are `{ "builtin": "mic-mute" }`, `{ "builtin": "lock" }`,
  `{ "builtin": "discord-mute" }` and `{ "builtin": "discord-deafen" }`, which the review shows
  like a key. The PC runs each of these at most
  every 300 ms, and not while LibreShard is paused. The tablet learns the target and its name
  (`{ builtin: 'audio-output', name: 'Headphones' }`), never the device's id. Without asking for
  any permission, the shard also learns the state of these actions: `Shard.onState` gives
  `v.actions` with `{ on }` for the microphone (muted), an output (in use) and Discord (muted or
  deafened; `null` while Discord isn't connected), and `{ value }`
  for a program's volume on the action's range (`null` while that program plays nothing). Set
  `minAppVersion` to `"0.8.2"` when you use them.
- **MIDI** (LibreShard 0.8.2). An action can send MIDI to a music program, lighting or video
  software: `{ "midi": { "type": "note" | "cc" | "program", "channel": 1–16, "number": 0–127,
  "value"?: 0–127 } }`. A note plays for a moment on a tap, and while held with `data-action-hold`;
  `value` is its velocity, or a CC's fixed value (127 when left out). A `value` action can send a
  CC without a `value`: the slider's value, mapped onto 0–127. It can be the `default` (a shard for a
  DAW), shown in the review like a key, or picked with **MIDI…** in the Actions window. The port is
  always the PC's: on Windows the one picked in Settings → MIDI (a Windows MIDI Services loopback
  or loopMIDI), on Linux LibreShard's own port, "LibreShard". The tablet only learns that the
  action sends MIDI (`{ midi: true }`). Set `minAppVersion` to `"0.8.2"`.
- **Defaults need approval** like `permissions.keys`: the install review lists every action with the
  key it would press or the steps of its macro, and a new version that changes a default asks again.
  What the user picks in the Actions window (keys, a macro of their own, something to open or a sound) needs no approval.
- The user can change, remove or restore each key in **Actions** on the shard's card, which warns
  about two actions on the same key, system shortcuts and, on Windows, keys another program took.
  Changes reach the open shard at once (`Shard.onActions`).
- `data-action` wins over `data-key` on the same element, so a button can carry both (with that key in
  `permissions.keys`) and still work on LibreShard 0.6, which ignores `actions` and `data-action`.
  Otherwise set `minAppVersion` to `"0.7.0"`.
- A shard can mix actions and `permissions.keys`. Keep fixed keys for what's the same everywhere.
- The bundled shards show the patterns: Discord (a default per system), Desktop (per desktop, and
  `null` where a desktop has no such shortcut), Video calls (one group per program) and VS Code.

## Limiting a shard to certain apps

```json
"apps": ["photoshop", "affinity photo"]
```

Each string is compared, case-insensitively and as a partial match, with the program in front (its
name and executable). If none matches, LibreShard doesn't press anything and the tablet says which
app it expected. Prefer specific strings (`adobe photoshop` rather than `ps`).

These are only **suggestions**: the user decides in the PC window (**Apps** on the shard's card),
can add programs, or remove the restriction. Leave `apps` out for shards that work anywhere (media
keys, a numpad).

## Settings the user changes on the PC

```json
"settings": [
  { "id": "layout", "type": "select", "label": { "en": "Layout", "es": "Distribución" },
    "options": [ { "value": "compact", "label": "Compact" }, { "value": "wide", "label": "Wide" } ],
    "default": "wide" },
  { "id": "confirm", "type": "toggle", "label": "Confirm critical actions", "default": true },
  { "id": "scenes", "type": "number", "label": "Scene buttons", "min": 1, "max": 6, "step": 1, "default": 4 },
  { "id": "title", "type": "text", "label": "Title", "maxLength": 40, "default": "My shard" },
  { "id": "accent", "type": "color", "label": "Accent", "default": "#22d3ee" }
]
```

- Types: `toggle`, `select` (`options` as texts or `{ value, label }`), `number` (`min`, `max`,
  `step`), `text` (`maxLength`, up to 200) and `color` (`#rrggbb`). Up to 30 settings.
- A label is a text or `{ "en": "…", "es": "…" }`.
- The PC builds the form, checks every value against your declaration and sends the values to the
  shard: read them with `Shard.settings()` and follow changes with `Shard.onSettings(cb)`.
- Settings are data, never code. An invalid declaration rejects the shard.

A common pattern: a setting that picks the program, and JavaScript that points each button at that
program's action (one `group` of actions per program, as the bundled Video calls shard does), or
fills `data-key` from a key map per program (as [Image editing](https://github.com/libreshard/gallery-shards/tree/main/edicion-imagen)
in the gallery's repository does, for LibreShard before 0.7).

## Languages

A shard can be in one language only. To ship several:

1. Add a `strings.js` that sets
   `window.SHARD_STRINGS = { en: { title: 'My shard' }, es: { title: 'Mi shard' } }`, and load it
   before your own scripts.
2. Mark texts with `data-i18n="title"` (text) or `data-i18n-aria="title"` (`aria-label`).
3. In JavaScript, `Shard.t('title', { name: 'x' })` translates, and `Shard.translate(root)`
   re-fills a part of the page you built later.

LibreShard uses the language chosen on the PC, else the tablet's. Missing texts fall back to
English, then to the key. It must be a script, not a JSON file: shards can't `fetch`.

## Design rules

- The shard takes **the whole screen**. Use relative units (`%`, `vw`, `vh`, grid, flex) and check
  it in portrait and landscape, on a phone and a tablet.
- **Keep the floating button's corner free** (about 64 px): the viewer draws its button on top of
  it. It's the top-left corner unless the user moved the button in the tablet's settings, and it
  needs more room if they made it larger. `Shard.corner` (`'tl'`, `'tr'`, `'bl'` or `'br'`) and
  `Shard.cornerSize` (in px) say which and how much; LibreShard versions before 0.6 don't set them,
  and then it's always top-left. With the template's `libreshard.css` there's nothing to do: its
  header (`.ls-head`), help sheet (`.ls-sheet`) and close button (`.ls-close`) follow the corner by
  themselves (`data-ls-corner` on `<html>`, `--ls-corner`).
- Buttons should be at least ~48 px for a finger.
- Want LibreShard's look? The template's `libreshard.css` gives you the navy/cyan/gold styles
  (`.ls-app`, `.ls-head`, `.ls-btn`, icons as `<span class="ls-i i-copy"></span>`), and
  `libreshard.js` a few helpers. Both are optional, and you can copy them freely (MIT-0).

## Live data from the PC

Since LibreShard 0.7.2 a shard can show what's happening on the PC: the volume, what's playing,
CPU and RAM use, and which app is in front. Ask for what you need in the manifest:

```json
"permissions": { "state": ["volume", "media", "system", "app"] }
```

```js
document.addEventListener('DOMContentLoaded', async () => {
  const first = await Shard.state();      // waits for the first values
  Shard.onState((v) => render(v));        // then every change, at most 4 times a second
});
```

| Kind | Value | |
|---|---|---|
| `volume` | `{ level, muted }` | The master volume, `level` from 0 to 100. |
| `media` | `{ title, artist, album, status, cover }`, or `null` when nothing plays | `status` is `playing`, `paused` or `stopped`. `cover` is an address for an `<img>` (or `null`): set it as `src` as it comes. On Windows, the media session the volume flyout shows; on Linux, the MPRIS players (a cover only when the player gives a local file). |
| `system` | `{ cpu, ram, gpu }` | Percent in use. `gpu` (LibreShard 0.8.2) is the busiest engine of the main graphics card, as Task Manager shows it; it's left out where the PC can't tell (on Linux, only AMD and NVIDIA cards give it). |
| `app` | `{ name }`, or `null` when unknown | The name of the program in front. Never a window title. |
| `actions` | `{ id: { on } \| { value } }` | 0.8.2, with no permission: the state of each of the shard's actions bound to the microphone, an output or a program's volume (see "Actions"). |

- Each kind is in the values only if the user approved it. A kind can be `null` while the PC can't
  tell (no sound device, a desktop without the tools).
- The install review shows what the shard can see, and approving it is like approving keys: a kind
  that a new version adds waits until the user approves it again. Without approval, `Shard.state()`
  answers `{}`.
- The PC only reads while a shard that asked is open on some tablet, and reading never acts on the
  PC: the pause doesn't stop it.
- Older versions of LibreShard ignore `permissions.state` and have no `Shard.state`: check
  `typeof Shard.state === 'function'`, or set `minAppVersion` to `"0.7.2"`.
- Showing data is all a shard does with it: there's no way to send it anywhere (no network).

## Mouse and scroll

Since LibreShard 0.7.2 a shard can move the PC's mouse, click and turn the wheel: a touchpad, a
scroll strip, a "click here" button for a game. Ask for it in the manifest:

```json
"permissions": { "pointer": true }
```

```js
Shard.pointer.move(12, -3);     // px, relative to where the pointer is
Shard.pointer.scroll(0, 1.5);   // wheel notches: positive y scrolls down, positive x right
Shard.pointer.click();          // 'left' (default), 'right' or 'middle'
Shard.pointer.down('left');     // hold a button (to drag)...
Shard.pointer.up('left');       // ...and let it go
```

Or with no JavaScript, a strip that scrolls the PC when a finger drags inside it:

```html
<div data-scroll="30">Scroll</div>
```

- Call `move` and `scroll` as often as you like (on every `pointermove`): they add up and go to the
  PC at most every 16 ms, moves in whole pixels and scrolls in notches with fractions. A click first
  sends what was waiting, so it lands where the pointer went.
- `data-scroll` scrolls like a page on the tablet: dragging up scrolls down. Its value is how many
  px of finger make one notch (40 if empty); a negative value turns it around.
- A held button is let go when the shard closes, the tablet hides it or the PC pauses, like a held key.
- The install review shows that the shard can use the mouse, and the user approves it like keys. A
  version that adds it waits until they approve it again.
- A click never reaches LibreShard itself: while the pointer is over one of its windows, or one of
  its dialogs is open, the tablet gets a notice instead. Moves still go anywhere.
- With `apps` in the manifest, the mouse only works while one of those apps is in front.
- Older versions of LibreShard ignore `permissions.pointer` and have no `Shard.pointer`: set
  `minAppVersion` to `"0.7.2"`.
- The bundled Touchpad shard ([shards/touchpad](../shards/touchpad)) uses all of it.

## Using connectors

Since LibreShard 0.8 a shard can work with other programs through **connectors**: small programs
the user installs on the PC (in **Connectors**) that talk to an app such as OBS Studio. A connector
publishes what it knows (the scenes, whether it's recording) and offers actions (start recording,
switch scene). A shard never talks to the app itself: it names a connector's action, and reads what
the connector publishes.

```json
"actions": [
  { "id": "rec", "label": "Record", "default": { "connector": "obs", "action": "record.toggle" } },
  { "id": "game", "label": "Gaming scene", "default": { "connector": "obs", "action": "scene", "value": "Gaming" } },
  { "id": "scene", "label": "Scene", "kind": "value", "options": true, "default": { "connector": "obs", "action": "scene" } },
  { "id": "mic", "label": "Mic volume", "kind": "value" }
],
"permissions": { "connectors": ["obs"] }
```

```js
Shard.action('rec');                       // like any action
Shard.set('scene', 'Chatting');            // a text, for an action with "options"
const s = await Shard.state();             // { connectors: { obs: { recording, scene, scenes, … } },
                                           //   connectorStatus: { obs: 'connected' } }
Shard.onState((v) => light(v.connectors.obs.recording));
```

- **Any action can go to a connector's action.** As a `default`, name the connector and its action
  (the connector's page or its manifest lists them). A button that sets a value gives a fixed
  `value` (the scene it picks). What an action needs besides that, such as which source to mute, is
  never in the manifest: the user picks it on the PC, in **Connector…** in the Actions window, which
  also lets the user send any action to any installed connector.
- **`"options": true`** on a `value` action (no `min`, `max` or `step`) makes it take a text instead
  of a number: one of a list the connector publishes, such as its scenes. Send it with
  `Shard.set(id, text)` (up to 200 characters). A connector's numeric action takes a `value` action's
  number mapped from its range onto the connector's, so a 0–100 slider works with a 0–1 volume.
- **Defaults need approval**, like keys: the review shows "OBS: Record". If the connector isn't
  installed or is turned off, the action does nothing (`Shard.actions()` gives `null` for it), the
  Actions window says which connector it needs, and a tap tells the user.
- **`permissions.connectors`** lists the connectors whose state the shard may read, up to 10. The
  review shows them and the user approves them like keys; one a new version adds waits for approval.
  `connectorStatus` says whether each one works: `connected`, `connecting`, `disconnected` or `error`
  (as the connector reports it), `running` or `starting`, `restarting`, `crashed`, `stopped`,
  `disabled`, or `missing` (not installed). Its state is `{}` while it has none.
- A connector's action works whatever app is in front (it doesn't press keys), but not while
  LibreShard is paused. If it fails, the tablet says why (not running, no answer in time).
- The shard never sees a connector's settings, passwords or log.
- Older versions ignore `permissions.connectors` and reject connector defaults and `options`: set
  `minAppVersion` to `"0.8.0"`.

### The OBS Studio connector

LibreShard comes with an OBS Studio connector, id `obs` (OBS 28 or newer, through its WebSocket
server). It starts off: the user turns it on in **Connectors** and copies the server password from
OBS (Tools → WebSocket Server Settings).

| Actions | Notes |
|---|---|
| `record.toggle`, `record.start`, `record.stop` | |
| `record.pause.toggle`, `record.pause`, `record.resume` | |
| `stream.toggle`, `stream.start`, `stream.stop` | |
| `virtualcam.toggle`, `virtualcam.start`, `virtualcam.stop` | |
| `replay.toggle`, `replay.start`, `replay.stop`, `replay.save` | The replay buffer must be enabled in OBS's output settings |
| `scene` | `value` with `options`: a scene name |
| `preview-scene` | `value` with `options`: a scene name; only in studio mode |
| `studio-mode.toggle`, `studio-mode.transition` | |
| `transition` | `value` with `options`: a transition name |
| `screenshot` | The program scene, saved in OBS's recording folder |
| `source.toggle`, `source.show`, `source.hide` | The scene and the source are picked on the PC |
| `input.mute.toggle`, `input.mute`, `input.unmute` | The audio source is picked on the PC |
| `input.volume` | `value`, 0–100 like OBS's own volume slider; the audio source is picked on the PC |

Its state, in `connectors.obs` (use brackets for the names with a dot: `obs['record.paused']`):

| Key | Type | |
|---|---|---|
| `recording`, `record.paused`, `streaming`, `virtualcam`, `replay`, `studio-mode` | boolean | |
| `record.time`, `stream.time` | string | `"01:02:03"`, only while it runs |
| `scene`, `preview-scene`, `transition` | string | `preview-scene` only in studio mode |
| `scenes` | list | Top first, as OBS shows them |
| `transitions`, `sources` | list | |
| `inputs` | list | The sources with audio |
| `muted` | list | The audio sources muted now |
| `stats.fps`, `stats.cpu`, `stats.render-skipped`, `stats.output-skipped` | number | Every 2 seconds |

While OBS is closed or unreachable, `connectorStatus.obs` is `disconnected` (or `error` with a wrong
password) and the state is `{}`.

## What a shard can't do

Every shard file is served with this Content Security Policy:

```
default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline';
img-src 'self' data:; font-src 'self' data:; connect-src 'none'; form-action 'none'
```

So a shard:

- can't load anything from the internet: no CDNs, no Google Fonts, no `fetch`, no WebSocket.
  Everything must live in the folder or be embedded as `data:`;
- runs in a sandboxed iframe: it can't read the viewer, other shards or the tablet's storage;
- can only ask the viewer to press keys from its own manifest, and the PC checks that again;
- only gets the live data the user approved for it, and never a window's title;
- can only use the mouse if the user approved it, and can't click on LibreShard's own windows;
- can't run programs or commands on the PC, and a value action only sends a number (or a short text)
  to a target the user approved or chose on the PC;
- only reaches a connector through actions the user approved or picked, and only reads the
  connectors the user approved for it.

Two side effects: `mask-image` with a file from the shard may fail (embed masks as `data:` URLs;
`<img>` and `background-image` work with files), and `localStorage` throws (use `Shard.save()`).

## Sharing your shard

- **Package it** as a `.zip` of the folder, or rename the zip to `.libreshard` so a double click
  opens it in LibreShard. "Export…" on the shard's card in the Shards tab does this for you (hidden
  files such as `.git` are left out). `manifest.json` may be at the root or inside a single top-level folder.
  Limits: 50 MB uncompressed and 2,000 files.
- **Installing:** users drag the file onto the LibreShard window (or use "Install from .zip…").
  LibreShard shows a review with every key, the apps and the size before installing. Updates show
  what changed. If you host the file on the web (a GitHub release, your site), "Install from URL…" downloads it from
  its `https://` address. A link on your page can do it in one click:

  ```html
  <a href="libreshard://install?url=https%3A%2F%2Fgithub.com%2Fyou%2Fmy-shard%2Freleases%2Fdownload%2Fv1.0.0%2Fmy-shard-1.0.0.libreshard">Install in LibreShard</a>
  ```

  The `url` parameter is the file's address, URL-encoded (`encodeURIComponent`). LibreShard asks
  before downloading and shows the review before installing. The browser asks first too. It works
  where LibreShard was installed with its installer or `.deb` (not the AppImage); keep a plain
  download link next to it.
- **Set `minAppVersion`** to the LibreShard version you tested with.
- **Choose a license.** Your shard is your own work: LibreShard doesn't impose any license on it.
  Add a `LICENSE` file so others know what they may do with it. The template and LibreShard's base
  files are MIT-0, so copying them adds no obligations.
- **Respect other people's material.** Only include images, logos, icons, fonts and sounds you have
  the right to share. Game fan kits and icon packs often allow personal use but not redistribution:
  the [SC MFD](https://github.com/libreshard/gallery-shards/tree/main/sc-mfd) game shard draws its own
  icons and uses no game artwork for that reason.
- **Name it clearly.** "Photo tools for LibreShard" is fine; see [TRADEMARKS.md](../TRADEMARKS.md).
- **Selling it?** See [Selling your shard](selling-shards.md): a license to start from, where to sell,
  and how to list a paid shard in the gallery.
- **List it in the gallery** so people find it in the app: see [how to publish](https://github.com/libreshard/shards#publish-your-shard)
  (an entry with your file's address and sha256, reviewed before it's listed).
- Then tell people about it: open a discussion in the LibreShard repository.

## Shards made in the editor

You don't need any of the above for a grid of buttons: **New shard** in the Shards tab opens the
shard editor, where you place buttons, choose their keys, texts, icons and colors, add pages and
pick its categories.
Saving installs it like any other shard, ready on the tablet; its card shows an "Editor" badge.
Each button runs an action, named after its text unless you give it another name, so **Actions**
on its card lets you change any button's keys later without opening the editor. Several buttons
can share one action. An action presses keys, runs a macro, opens a program, file, folder or web
page, or plays a sound, picked as in **Actions**; a **Tap** button can also run other actions on a
long press and a double tap. What an action opens or plays is kept on your PC only: whoever
installs a shard you share picks their own. If you change an action in the editor, saving uses
that, even if you had picked something else for it in **Actions**.

The editor also has **widgets**, buttons that work on the tablet alone and send nothing to the PC:
a **clock** (24 or 12 hours, with or without seconds), a **timer** (tap to start or pause, hold to
reset; at zero it vibrates and blinks until tapped), a **stopwatch** (tap to start or pause, hold
to reset) and a **counter** (tap to add its step, hold to subtract one or to reset). Each tablet
remembers where its timers, stopwatches and counters were, even if the page reloads.

**Edit** on its card opens it again. A shard made in the editor that you got from someone else (from
the gallery, a web address or a file) says **Edit a copy** instead: saving it creates a new shard of
yours, with "(copy)" after its name and the original's author and license, and the original stays
as it is and keeps getting its updates.

Its folder has one extra file, `panel.json`, which is what the editor reads back; the
rest (`index.html`, `layout.js`, the styles and scripts) is generated from it, so editing those
files by hand is lost on the next save. `panel.json` may still change before LibreShard 1.0.
Since 0.7.0 the editor saves format 2, with actions, which needs LibreShard 0.7.0 or newer; it opens
shards made with earlier versions and converts them when you save them.
For anything beyond a grid, write a shard as described in this guide, or let an AI assistant write
it ([how](ai-assistant.md)).

**From a Stream Deck profile:** "Import Stream Deck profile…" in the Shards tab (or dropping a
`.streamDeckProfile` file on the window) opens a profile exported from the Stream Deck app as a
new, unsaved shard: pages, folders, labels, images, hotkeys, hotkey switches and media keys. Text,
key sequences and Multi Actions become macros, Key Logic's double and long presses the button's
double tap and long press, and Open and Website actions open the same thing on your PC: the
import's summary lists each program, file or address, to **Use** or **Leave unassigned** (and pick
later in **Actions**); one that isn't on this PC starts unassigned. Buttons it can't import keep
their label and image, marked in the editor with the reason in their note.
