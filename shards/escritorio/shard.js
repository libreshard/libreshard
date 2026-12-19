// The system's shortcuts are actions with a default per system and desktop (manifest.json), checked
// on Windows 11, Ubuntu 24.04 (GNOME 46, Xorg) and XFCE 4.18 (2026-11). "linux" holds GNOME's, for
// GNOME and any other desktop. No default (null) where the desktop has no such shortcut: GNOME has
// no "show desktop", XFCE no overview of all windows, and Windows doesn't accept an injected Win+L
// (the lock is handled by the logon process). The user can give any of them a key on the PC.

function apply(keys) {
  LS.showActions(keys, Shard.t('noKey'));
  // On Windows a lock key can't work, so "Lock" without one says why and takes no taps
  const lock = document.querySelector('[data-action="lock"]');
  const noLock = Shard.platform === 'windows' && !keys.lock;
  lock.classList.toggle('is-off', noLock);
  if (noLock) lock.querySelector('.ls-key').textContent = Shard.t('noLockWindows');
}

LS.ready(() => {
  // The editing keys are the same everywhere: show each one's combo under its label
  for (const el of document.querySelectorAll('[data-key]')) {
    const label = el.querySelector('.ls-key:not(.switch-hint)');
    if (label) label.textContent = LS.keyLabel(el.dataset.key);
  }
  LS.actions(apply);
});
