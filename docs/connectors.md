# Writing connectors

A **connector** is a small program that runs on the PC and talks to another program for your
shards. For example, the OBS Studio connector that comes with LibreShard 0.8 talks to OBS. A
connector offers **actions** that a shard's buttons can run, such as "start recording" or "switch
scene". It also publishes **state**, such as "recording" or "the active scene", that buttons can
light up with.

You write a connector when keys aren't enough. Some programs have an API: OBS's WebSocket, a game's
telemetry, a mixer's OSC, a smart home's REST API. Some write their state to a file, like a game's
journal. A connector lets a button act through that API and show what's going on.

This guide is for LibreShard 0.8.0 and later. A complete example that reads files is in
[connector-examples/elite-dangerous](connector-examples/elite-dangerous/). For how shards use a
connector, see "Using connectors" in [shards.md](shards.md#using-connectors).

## How it runs

A connector is plain JavaScript in a hidden page, sandboxed like a web page with no network of
its own. It can't use Node, read the disk, run programs or press keys. Everything goes through
`window.Connector`, and LibreShard checks every call:

- **Network:** only the destinations listed in the manifest's `connect`, opened by LibreShard.
  Each one is checked again on every redirect and on the address its name resolves to.
- **Files:** only what the user picked on the PC for the manifest's `files` entries. The connector
  reads them by name and never learns the path. It can't write to them.
- **Settings and secrets:** the values the user typed in the connector's settings on the PC.
  Secrets (a password, a token) are stored encrypted and only given to this connector.
- **Tablets and shards** never talk to the connector. A shard names one of its actions, and
  LibreShard runs it. A shard reads its state only if the user approved that.

Before anyone installs your connector, LibreShard shows them what it may do: where it connects
(things on the internet shown apart), the files it reads, its actions, its state and its secrets.
An update that adds any of these shows what changed and asks again.

## The folder

```
my-connector/
├── manifest.json
└── connector.js
```

Other files (more modules, images) may sit next to them, up to 200 files and 5 MB in all. The
JavaScript may be up to 1 MB and must stay readable: the gallery's review reads it. Package the
folder as a `.zip` and rename it to `.libreshard`. People install it in **Connectors → Install
from a file** or **Install from a web address**, or from the connector gallery.

While you work on it, copy the folder into the connectors folder (**Connectors → Open connectors
folder**) and restart LibreShard. Its card has **Details**, with its log and status, and
**Restart**.

## manifest.json

```json
{
  "id": "my-mixer",
  "type": "connector",
  "name": "My Mixer",
  "version": "1.0.0",
  "author": "Your name",
  "license": "MIT",
  "url": "https://github.com/you/my-mixer-connector",
  "minAppVersion": "0.8.1",
  "description": "Mutes channels and shows their levels on a My Mixer desk.",
  "icon": "🎚️",
  "main": "connector.js",
  "connect": ["udp://{host}:10023"],
  "settings": [
    { "id": "host", "type": "host", "label": "Mixer address", "default": "192.168.1.20" }
  ],
  "actions": [
    { "id": "mute", "label": "Mute a channel", "params": [{ "id": "channel", "label": "Channel", "from": "channels" }] },
    { "id": "main-level", "label": "Main level", "kind": "value", "min": 0, "max": 100 }
  ],
  "state": [
    { "id": "channels", "type": "list", "label": "Channels" },
    { "id": "muted", "type": "list", "label": "Muted channels" },
    { "id": "main-level", "type": "number", "label": "Main level" }
  ]
}
```

| Field | What it is |
|---|---|
| `id` | Lowercase letters, digits and hyphens, up to 64. It can't be the id of a connector that comes with LibreShard (`obs`). |
| `type` | Always `"connector"`. |
| `name`, `version`, `author`, `license`, `url`, `minAppVersion`, `description`, `icon` | The same as a shard's (see [shards.md](shards.md#manifestjson)). Set `minAppVersion` to the version whose features you use: `"0.8.0"` for HTTP and WebSockets, `"0.8.1"` for TCP, UDP, OSC, gRPC and files. |
| `main` | The script to run, inside the folder (`connector.js` by default). `.mjs` runs as a module. |
| `connect` | Where it may connect, up to 20 (below). |
| `settings` | What the user fills in on the PC (below). |
| `actions` | What buttons can run, up to 100 (below). |
| `state` | What it publishes, up to 250 keys (below). |
| `files` | Files or folders it may read, up to 5 (0.8.1, below). |

Labels (`label`, `description`) are text or an object by language: `{ "en": "Mute", "es": "Silenciar" }`.

### connect

Each destination is `scheme://host:port`:

- `ws`, `wss`, `http`, `https`: WebSockets and HTTP. The port defaults to the scheme's own, and
  the path doesn't matter.
- `tcp`, `udp` (0.8.1): sockets of bytes. They need a port and have no path.
- `grpc` (cleartext, needs a port) and `grpcs` (TLS, 443 by default) (0.8.1): gRPC, with no path.

The host and the port can name a setting in braces: `ws://{host}:{port}` needs a `host` setting
and a `number` setting called `port`. The user then picks where it connects, for example OBS on
another PC. Use this whenever the program can run on another machine.

The review groups destinations by where they are: this PC, the user's network, the internet, or
an address the user typed. List only what you need: every destination is shown before installing.
A connector can never reach LibreShard itself.

### settings

The same types as a shard's settings (`text`, `number`, `toggle`, `select`…), plus:

- `host`: an address or a name, for `{host}` in `connect`.
- `secret`: a password or a token. It's stored encrypted and never shown again in the PC window,
  which only says whether one is set. It has no default.

When the user changes the settings, the connector starts again with the new ones.

### actions

```json
{ "id": "record.toggle", "label": "Start/stop recording" }
{ "id": "scene", "label": "Scene", "kind": "value", "options": "scenes" }
{ "id": "volume", "label": "Volume", "kind": "value", "min": 0, "max": 100, "step": 1 }
{ "id": "input.mute", "label": "Mute a source", "params": [{ "id": "input", "label": "Source", "from": "inputs" }] }
```

- A plain action is a **trigger**, for a button.
- `"kind": "value"` takes a number in `min`–`max` by `step` (0, 100 and 1 by default), from a
  slider. With `options` instead, it takes one of the texts of a `list` in `state`, such as a
  scene's name. LibreShard checks the value against your range or your current list before your
  handler runs.
- `params` (up to 5) are picked on the PC when the user assigns the action, from a `list` in
  `state`, such as which source to mute. The tablet never sends them.

Action and state ids are letters, digits and `- _ .`, up to 64 characters.

### state

```json
{ "id": "recording", "type": "boolean", "label": "Recording" }
{ "id": "scene", "type": "string", "label": "Active scene" }
{ "id": "scenes", "type": "list", "label": "Scenes" }
{ "id": "cpu", "type": "number", "label": "CPU use" }
```

Types are `boolean`, `number`, `string` and `list` (texts). A shard sees these values only if its
manifest asks for your connector in `permissions.connectors` and the user approved it.

### files (0.8.1)

```json
{
  "id": "journal", "type": "folder",
  "label": "Journal folder",
  "description": "Where the game writes its journal",
  "suggest": "{home}/Saved Games/Frontier Developments/Elite Dangerous"
}
```

`type` is `file` or `folder`. The user picks it in a dialog on the PC, in the connector's
settings. `suggest` is where that dialog opens: `{home}`, `{documents}`, `{appData}` or
`{localAppData}`, then a path with `/`. A `file` may give `extensions` (`["json", "log"]`) for the
dialog's filter.

## window.Connector

```js
const settings = await Connector.settings();   // { host: '…', password: '…' }, secrets included

Connector.onAction('record.toggle', async () => {
  await obs.call('ToggleRecord');
});
Connector.onAction('scene', async ({ value }) => {   // a value action: the number or the text
  await obs.call('SetCurrentProgramScene', { sceneName: value });
});
Connector.onAction('input.mute', async ({ params }) => {
  await obs.call('ToggleInputMute', { inputName: params.input });
});

Connector.setStatus('connecting');
Connector.setState({ recording: false, scenes: ['Main', 'Gaming'] });
```

| Call | What it does |
|---|---|
| `settings()` | Resolves with the settings, secrets included. |
| `onAction(id, handler)` | `handler({ value, params })` runs when a button uses that action. It has 5 seconds. To report a failure, throw, or return `false` or `{ ok: false, error }`, and the tablet says the action failed. |
| `setState(values)` | Merges these values into your published state. `null` removes a key. Only declared keys, with their declared types; up to 64 KB a value and 256 KB in all. Shards get it at most 10 times a second. |
| `setStatus(status, message)` | `connected`, `connecting`, `disconnected` or `error`, with a short message for the PC window. When the program goes away, clear your state too, so no button shows something stale. |
| `fetch(url, { method, headers, body })` | An HTTP request to a declared destination. Resolves with `{ status, statusText, ok, headers, body, url }`. The body is text, up to 1 MB sent and 5 MB received. Redirects are followed (3) only to declared destinations. 30 s. |
| `ws(url, protocols)` | A WebSocket to a declared destination: `{ on(event, cb), send(data), close(code, reason), readyState() }`. Events: `open`, `message` (text, or a `Uint8Array` for binary), `error`, `close` (`{ code, reason }`). |
| `socket(url, { osc })` (0.8.1) | A TCP or UDP socket to a declared `tcp://` or `udp://` destination: `{ on, send, close, readyState }`. Events: `open`, `data` (a `Uint8Array`), `error`, `close`. With `{ osc: true }` (UDP only), `send({ address, args })` and `data` give OSC packets. |
| `grpc.unary(url, method, bytes, { metadata, timeout })` (0.8.1) | A gRPC call to a declared destination. `method` is `"package.Service/Method"`. Messages are bytes, which you encode and decode yourself. Resolves with `{ message, metadata }`. |
| `grpc.stream(url, method, bytes, options)` (0.8.1) | A server stream: `{ on(event, cb), cancel() }`, with the events `message` and `end`. |
| `files.read(id, { name, start })` (0.8.1) | A picked file (or the file `name` in a picked folder) as text from byte `start`. Resolves with `{ text, size, modified }`, up to 5 MB at a time. |
| `files.list(id)`, `files.watch(id, cb)` (0.8.1) | A picked folder's files, and a callback when something in it changes. |
| `store.get()`, `store.set(value)` | Your own data, kept between runs, up to 256 KB of JSON. |
| `log(...)`, `warn(...)`, `error(...)` | Lines for your connector's log, in its **Details** on the PC. |

There are up to 8 HTTP requests and 8 sockets (WebSockets, TCP, UDP and gRPC streams together) at a
time. A failure from `fetch`, a socket or `store` is an `Error`. A failure from `files` or `grpc`
is a plain `{ code, message }`, because only an `Error`'s message would get through.

### Things to know

- **It runs all the time** while it's on. Reconnect by yourself when the program closes, waiting a
  little longer each time, and say so with `setStatus`.
- **It can be stopped** at any moment: when the user changes its settings, turns it off, or
  LibreShard quits. Don't rely on running code when it ends.
- **It's watched.** A page whose JavaScript is stuck for a few seconds is closed and started again.
  After five failures in a row it stays stopped until the user restarts it.
- **Pausing LibreShard** stops actions, but not reading: your connections stay open.
- `crypto.subtle` works (the page is a secure context), for a password challenge, say. Keep your
  own data with `Connector.store`.
- There are no npm packages at run time. Bundle what you need into your script, readable, or write
  it yourself: the Star Citizen connector has its own small protobuf decoder.

## Publishing in the gallery

The [connector gallery](https://github.com/libreshard/shards#publish-your-connector) lists
connectors whose code a maintainer read. You publish yourself, from your own GitHub account. The
entry names that account, and only you can publish its updates. People see where it connects and
what it reads before downloading anything, and LibreShard installs only the exact file that was
reviewed. See the gallery's README for the steps and its policy for what a review checks.
