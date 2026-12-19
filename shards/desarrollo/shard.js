// VS Code's default shortcuts are the actions' defaults (manifest.json), checked in VS Code 1.144 on
// Windows 11 (2026-11) with a clean profile. Format is Shift+Alt+F on Windows and Ctrl+Shift+I on
// Linux (VS Code's Linux default; not checked in the app, which isn't installed on the Linux test
// machines). Someone who changed a shortcut in VS Code changes it in the shard's Actions too.
LS.ready(() => LS.actions((keys) => LS.showActions(keys, Shard.t('noKey'))));
