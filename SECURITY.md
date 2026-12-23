# Security

LibreShard presses keys on your PC when someone taps a tablet. That's powerful, so this page
explains what LibreShard protects against, what it doesn't, and how to report a problem.

## Reporting a vulnerability

Please **don't open a public issue** for a security problem. Instead:

- Use GitHub's private reporting: **Security → Report a vulnerability** in the
  [repository](https://github.com/libreshard/libreshard/security/advisories/new), or
- write to **security@libreshard.com**.

Include the LibreShard version, your operating system and the steps to reproduce it. You'll get an
answer within a week. LibreShard is maintained by volunteers, so fixes may take a while, but we'll
keep you informed and credit you in the release notes if you want.

Only the latest release gets security fixes.

## What LibreShard protects

LibreShard has two halves: an app on your PC (the **agent**) that runs a small web server and
presses keys, and a **viewer** web page on the tablet. **Shards** are panels made of HTML, CSS and
JavaScript, written by anyone, that run inside the viewer.

| Threat | Protection |
|---|---|
| A shard tries to press keys it didn't declare | The agent only presses keys listed in the shard's `manifest.json` **and** approved by you on the PC. The check is in the agent, not in the tablet. |
| Someone edits a shard's manifest to add keys | New keys stay blocked until you approve them again in the PC window. |
| A shard with named actions | The tablet only names the action; the PC presses the key (or runs the macro) set for it on the PC. A default the shard suggests, key or macro, is approved like any other key (and again if a new version changes it; the review shows a macro's steps and the text it types); a key or macro you set yourself in **Actions** needs no approval. A macro checks the app in front before each step, and stops if you pause LibreShard. A backup brings back the keys you picked, and its summary lists every one before anything is applied. |
| A shard tries to open programs or files | A shard can't open anything by itself, and can't say what to open. You can set an action to **Open** a program, file, folder or web page, picked only on the PC, in the Actions window or the shard editor (the list of installed programs, a file dialog, an address you type there, or one you confirm, one by one, from a Stream Deck profile you import); the tablet only learns its name. A shard made in the editor keeps what its actions open on that PC only, never in the shard, so exporting or sharing it carries no paths. It opens without arguments, as if you clicked it, at most once a second, and not while LibreShard is paused. A backup restores what actions open only if you tick it, after seeing every target. |
| A shard tries to play sounds or reach your files through them | A shard can't name a sound or a file. Sounds are only added by you, in the PC window; LibreShard keeps its own copy, checks it (mp3, wav or ogg, up to 5 MB and 30 s) and plays it in a hidden window with no access to your files or the network. An action only names a sound by its fingerprint (hash), never a path. Sounds in a backup are checked the same way before they're added. |
| A shard reads what's happening on your PC | Only what its manifest asks for (the volume, what's playing, CPU and RAM use, the name of the app in front) and you approve when installing it; a kind a new version adds waits for your approval again. Never a window's title. The PC only reads while that shard is open on a tablet, sends it only to that tablet, and the shard can't send it anywhere (no network). A song's cover comes from the system's media session or a local file the player names, never from the internet. |
| A shard changes something on your PC through a slider | A slider (a "value" action) only sends a number. The PC checks it against the range the shard declared and sends it to a target of LibreShard's own, for now the master volume, that you approved when installing the shard or chose in its **Actions** window; the shard can't name another one. Nothing is set while LibreShard is paused or a shard limited to some apps is blocked. |
| A shard moves your mouse or clicks | Only a shard whose manifest asks for the mouse, and only after you approve it in the review (a version that adds it waits for approval again). Its clicks never reach LibreShard: while the pointer is over a LibreShard window, or one of its dialogs is open, the click is refused, so a shard can't approve itself. A shard limited to certain apps can only use the mouse while one of them is in front, every held button is released like a held key, and pausing LibreShard stops it. |
| A shard installed from someone else does something dangerous | Before installing, the PC shows every key, marks system shortcuts (Windows key, Ctrl+Alt) in red and warns when a shard can both open a system dialog and type text. |
| A shard tries to reach the internet, your PC, other shards or the tablet's saved token | Shards run in a sandboxed iframe without `allow-same-origin`, under a Content Security Policy with no network access. They can only send "press this key" messages to the viewer. |
| Another device on your network tries to connect | Each tablet pairs with a single-use code (or QR) that expires in 10 minutes, then gets its own token. The PC stores only a hash of each token. Failed pairing attempts are rate limited, and any device can be unpaired on its own. You can also require confirming every new device on the PC. |
| The **This PC** panel, which signs in without a pairing code | The app creates that one device itself, and the server only accepts it from the same machine (a loopback address), so its token is useless from anywhere else. While LibreShard's own window is in front, the panel's taps press nothing, so they can't change LibreShard's settings or approve keys. |
| A web page open in your PC's browser tries to control LibreShard | The server only answers requests addressed to its own hostnames and addresses (this stops DNS rebinding), and the WebSocket requires the viewer's own `Origin`. |
| Another device on your network asks for your shards | The shard list and the shards' files are only served to paired devices, with a session token they get when they sign in (and that ends when you unpair them). |
| A tablet moves from the PC's IP address to the fixed one | Only a signed-in tablet can ask for it. It gets a single-use link that expires in 60 seconds and only works for that same device; using it replaces the device's token, so the old address stops working on that tablet and no new device is added. |
| Another device on your network looks for LibreShard | To give the PC a fixed address (`libreshard.local`), LibreShard answers name lookups (mDNS, UDP port 5353) with the PC's address on that network, and nothing else. It only answers devices on the same network, with a private address unless you allow public networks. |
| Connections from outside your home network | By default only private addresses (LAN, link-local, Tailscale's range) can connect. On Windows, the installer offers firewall rules for private networks only: one for the server (TCP) and one for name lookups (UDP port 5353). |
| Oversized or flooding messages | Messages are limited in size and rate; floods close the connection. Releasing a key is never dropped, so no key stays stuck. |
| A malicious shard zip | Archives are extracted with checks for path traversal, links, size and file count. |
| A connector (0.8) tries to reach your files, the internet or your network | A connector runs on the PC in a hidden, sandboxed page with no access to your files and no network of its own. LibreShard opens each connection for it (web requests, WebSockets, TCP and UDP sockets, gRPC calls), only to the destinations its manifest declares or the address you typed in its settings, and checks where each name really points when connecting and on every redirect, so a name on the internet can't be turned into one on your network. It can never connect to LibreShard itself. A connector that asks to read files (0.8.1, a game's log folder, say) reads only the file or folder you chose for it in a dialog on the PC, by name, without ever learning where it is: never anything outside it, never through a link, and it can't write. |
| A connector you install from someone else | Connectors are installed only from the PC, from a file, a web address or the connector gallery (where a maintainer read the code), never from a tablet. The review shows where it connects (the internet apart), which files or folders it asks to read, what it can do, what it publishes for shards and which passwords it keeps; an update that adds any of them shows what's new. You can disable it, restart it or uninstall it in the Connectors tab, which also shows its log. |
| A connector's passwords and keys | They're stored encrypted on the PC (see the Linux note below) and only the connector receives them: never the PC window after you save them, the tablets, shards, the log or backups. |
| A shard uses a connector | A shard reaches a connector only through actions you approved (its defaults, shown in the review as "OBS: Record") or picked in its Actions window, and what an action needs besides a value (which source to mute) is always picked by you on the PC. The tablet only sends the action and, for a slider or a list, a number or a short text, which LibreShard checks against the connector's range or its current list. Reading what a connector publishes is a permission of its own, approved in the review. Pausing LibreShard stops connector actions. |
| A web request action (0.8) | Its address, method, headers and body are only typed by you in the PC's Actions window: the tablet and shards only learn its name and can only tap it, at most once a second. It follows redirects only to the same server, never connects to LibreShard itself, and only reads the answer's status. A header marked secret (a token) is stored encrypted on the PC like connectors' passwords, and never goes to the tablet, the log or backups. |

The full list of rules the code must keep is in [CONTEXT.md §6](CONTEXT.md#6-security-model).

## Known limitations

These are documented on purpose. Keep them in mind:

- **Local traffic isn't encrypted.** The tablet talks to the PC over plain HTTP and WebSocket. Someone
  who can sniff your network could capture a pairing code (it expires within minutes) or a device
  token. If you suspect that, unpair the device in the PC window. Use LibreShard on networks you
  trust; HTTPS with a local certificate may come later.
- **"Only in these apps" prevents mistakes, not attacks.** Limiting a shard to certain programs
  stops an accidental tap from firing shortcuts in the wrong app. A malicious shard author can simply
  leave the restriction out. What protects you is the key review at install time.
- **Running LibreShard as administrator** (needed for games that run elevated on Windows) gives the
  keys any shard presses the same power. Only do it if you trust every installed shard.
- **A shard's keys can still do a lot.** A shard approved for the Windows key, letters and Enter
  could open the Run dialog and type a command. The review warns about this combination; read it.
- **Public networks.** The advanced setting that accepts connections from public addresses removes
  one layer of protection. Only use it behind a VPN or a firewall you trust.
- **Killing the app abruptly** while a key is held can leave that key pressed. A normal quit releases
  every key.
- **On Linux, Chromium's storage isn't encrypted with the desktop keyring** (`--password-store=basic`),
  so opening the panel never asks to create one. LibreShard keeps no secrets there. The passwords and
  keys of connectors are therefore stored in your profile without real encryption on Linux (as OBS
  does with its own password); the connector's settings say so. On Windows and macOS they're
  encrypted by the system (DPAPI, the Keychain).
- **A connector does what its author wrote, within its destinations.** LibreShard limits where it
  connects and what it reaches on the PC, not what it does with the program it talks to: a connector
  for OBS can stop your stream. Install connectors you trust, and read the review.
- **Wayland (Linux) and macOS** are not fully supported: detecting the app in front may fail there,
  in which case shards limited to certain apps are blocked rather than allowed.

## Privacy

LibreShard sends no data about you anywhere. There's no telemetry, no account and no cloud service:
the app talks to the devices you pair on your own network, and shards can't reach the network.

It connects outside your network in three cases, plus the connectors you install, the web requests you set up and Discord if you set it up.

The **check for new versions**: once a day, and when
you press "Check now", it asks GitHub's API (`api.github.com`) which LibreShard release is the
latest. The request carries no information about you, your devices or your shards (only a generic
`LibreShard` User-Agent), and GitHub sees it like any visit from your address. LibreShard never
downloads or installs anything by itself: it shows a link to the download page. Turn it off in
Settings → "Check for new versions".

**The gallery**, when you open it (Shards → "Explore the gallery") and, if you installed shards,
with the daily check for new versions (the same setting turns both off): LibreShard reads its list
from `libreshard.com`, with the same generic User-Agent, to tell you when an installed shard has a
new version. Installing a shard from it downloads the file
its author published, and LibreShard only installs it if it's exactly the file that was reviewed
(same sha256 and size), after the usual review. The connector gallery (0.8.2, Connectors →
"Explore the gallery") comes in the same list and works the same way, with the connector review.

**Installing a shard from a web address** ("Install from URL…"), only when you ask: LibreShard
downloads that file from the server you gave, with the same generic User-Agent and nothing else,
and then shows the usual review before installing. It only uses `https://`, follows at most five
redirects, stops at 50 MB or 60 seconds, and refuses any server on a private network (your router,
a NAS, this PC), checking the address it actually connects to, so a web address can't be used to
reach devices on your network. A `libreshard://install?url=…` link on a web page starts the same
download, but only after LibreShard asks you (showing the server) and never installs without the
review. The log keeps only the server's name, never the full address (download
links often carry tokens).

**Connectors** (0.8) that you install connect only to the destinations listed in their review, or
to the address you type in their settings, and only through LibreShard (they have no network of
their own). Most talk to a program on your PC or your network (OBS, for example); a destination on
the internet is shown apart in the review. What they send there is up to the connector. The OBS
Studio connector that comes with LibreShard is off until you turn it on, and then connects only to
OBS's WebSocket server: `127.0.0.1:4455`, or the address and port you set.

**Web request actions** (0.8) send the request you typed in a shard's Actions window, to the address
you typed, when you tap its button or press **Try**: nothing else, and nothing about you beyond what
you wrote in it (plus a generic `LibreShard` User-Agent). The log keeps only the server's name.

**Discord** (0.8.2), only if you set it up in Settings → Discord with an application of your own
([how](docs/discord.md)): LibreShard talks to the Discord app on your PC through its local pipe,
and connects to `discord.com` only to get its access once you authorize it in Discord and to renew
that access every few days. Those requests carry your application's ID and secret, with the same
generic User-Agent, and nothing about you, your devices or your shards. The secret and the access
are stored encrypted like connectors' secrets, and never go to tablets, shards, logs or backups.
Discord tells LibreShard which account is signed in, as it does to any program that connects;
LibreShard doesn't keep or log it. **Forget** in Settings removes it all.

To help with bug reports, the app keeps a log on your PC (`logs/libreshard.log` in its data folder).
It never leaves the PC unless you copy it into a report yourself, and it holds no keys typed, window
titles, device names or network addresses.
