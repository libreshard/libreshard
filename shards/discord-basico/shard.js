// Discord's global keybinds are set up by the user (Settings → Keybinds) with combos no app uses.
// Each button names an action, and the PC presses the key set for it there (Actions on the shard's
// card); the defaults are in manifest.json. Checked with Discord 1.0.9266 on Windows 11 (2026-11):
// it records the injected combos (F13+ included) and reacts to them with another app in front, but
// not while its settings are open. On Linux, F13–F24 are missing from most keyboard maps, hence
// Ctrl+Shift+F1–F4 and F6 there; they were checked to reach apps under GNOME 46 and XFCE 4.18
// without being taken by the desktop.
const ACTIONS = ['talk', 'mute', 'deafen', 'camera', 'disconnect'];
// Discord's own name for each action, as shown in its Keybinds list
const DISCORD_NAME = { talk: 'aTalk', mute: 'aMute', deafen: 'aDeafen', camera: 'aCamera', disconnect: 'aDisconnect' };

// The setup sheet: one row per action with a button that sends its key while Discord records it
function renderBinds(keys) {
  const list = document.getElementById('binds');
  list.textContent = '';
  for (const act of ACTIONS) {
    const row = document.createElement('div');
    row.className = 'bind';
    const name = document.createElement('span');
    name.className = 'bind-name';
    name.textContent = Shard.t(DISCORD_NAME[act]);
    const combo = document.createElement('kbd');
    combo.textContent = keys[act] ? LS.keyLabel(keys[act].keys) : Shard.t('noKey');
    const send = document.createElement('button');
    send.className = 'ls-btn ls-btn--accent bind-send';
    send.dataset.action = act;
    send.textContent = Shard.t('send');
    row.append(name, combo, send);
    list.append(row);
  }
}

function apply(keys) {
  LS.showActions(keys, Shard.t('noKey'));
  renderBinds(keys);
}

LS.ready(() => {
  LS.actions(apply);
  LS.confirmTap(document.getElementById('disconnect'), () => Shard.action('disconnect'));
});
