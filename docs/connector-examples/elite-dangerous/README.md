# Elite Dangerous connector (example)

An example of a connector that only reads files. It lights a shard's buttons with your ship's state in
Elite Dangerous, like landing gear, lights, hardpoints and the cargo scoop. It also publishes fuel, cargo and the
current star system. It has no network access and no actions: the buttons still press the game's keys,
and the connector tells them whether they are on.

## What it reads

Elite Dangerous writes what is happening in the game to a folder. It is usually
`C:\Users\<you>\Saved Games\Frontier Developments\Elite Dangerous`. The connector reads two kinds of file there:

- `Status.json`: the game rewrites it whenever the ship's state changes. The connector turns its
  `Flags` bits into state keys such as `gear`, `lights` and `hardpoints`.
- `Journal.<date>.01.log`: one file per game session, with one JSON event per line. The connector
  reads only the lines added since its last read. It takes the star system from `Location`, `FSDJump` and
  `CarrierJump`, and the station from `Docked` and `Undocked`.

In `manifest.json`, the connector asks for that folder under `"files"`. When you install it, you
pick the folder on the PC: open **Connectors**, then **Settings** on its card, then **Choose…**. The dialog starts in the
usual place. The connector reads files in that folder by name only. It never learns where the folder is,
can't write to it, and can't read anything outside it.

## Trying it

1. Copy this folder (`elite-dangerous`) into LibreShard's connectors folder (**Connectors → Open
   connectors folder**), and restart LibreShard.
2. Approve it in **Connectors**, and choose the journal folder in its settings.
3. In the shard editor, open a button. Under "Lights up when", choose **Elite Dangerous**
   and a state such as **Landing gear down**. You can also show a value in a label with `{elite-dangerous.system}`.

## State

| Key | Type | From |
| --- | --- | --- |
| `docked`, `landed`, `gear`, `shields`, `supercruise`, `flight-assist-off`, `hardpoints`, `in-wing`, `lights`, `cargo-scoop`, `silent-running`, `scooping-fuel`, `mass-locked`, `fsd-charging`, `fsd-cooldown`, `low-fuel`, `overheating`, `in-danger`, `interdicted`, `in-srv`, `analysis-mode`, `night-vision` | boolean | `Status.json` `Flags` |
| `on-foot` | boolean | `Status.json` `Flags2` |
| `fuel` | number (tons in the main tank) | `Status.json` `Fuel.FuelMain` |
| `cargo` | number (tons) | `Status.json` `Cargo` |
| `legal-state` | string | `Status.json` `LegalState` |
| `system` | string | the journal |
| `station` | string, only while docked | the journal |

The [Elite Dangerous journal documentation](https://elite-journal.readthedocs.io/) lists every
flag and event, if you want to add more.

## The parts of `Connector` it uses

- `Connector.files.list('journal')`: the files in the folder, to find the newest journal.
- `Connector.files.read('journal', { name, start })`: a file's text from byte `start` on. It also gives the
  file's `size`, so the next read can start where this one ended.
- `Connector.files.watch('journal', cb)`: calls `cb({ name })` when a file in the folder changes.
- `Connector.setState` and `Connector.setStatus`.
