// Each program's shortcuts are actions in their own group ("zoom-mic", "teams-mic"…; defaults in
// manifest.json), checked in the apps (2026-11): Meet and Teams in a real meeting, Zoom 7.1 in its
// Settings → Keyboard shortcuts (not in a meeting). None of them is global by default: the meeting
// window has to be in front. Meet has no shortcut to leave, so "meet-leave" has no default. The
// "program" setting picks which group the buttons use.
const NAMES = { zoom: 'Zoom', teams: 'Microsoft Teams', meet: 'Google Meet' };

let program = 'zoom';
let keys = {};

function show() {
  for (const el of document.querySelectorAll('[data-act]')) {
    const id = `${program}-${el.dataset.act}`;
    // "Leave" only shows its key: it needs a second tap, so shard.js presses it
    if (el.id === 'leave') el.dataset.actionLabel = id;
    else el.dataset.action = id;
  }
  LS.showActions(keys, Shard.t('noKey'));
}

function applySettings(settings) {
  program = NAMES[settings.program] ? settings.program : 'zoom';
  document.getElementById('program').textContent = NAMES[program];
  document.getElementById('helpProgram').textContent = Shard.t('helpProgram', { name: NAMES[program] });
  show();
}

LS.ready(() => {
  LS.settings(applySettings);
  LS.actions((values) => { keys = values; show(); });
  LS.confirmTap(document.getElementById('leave'), () => Shard.action(`${program}-leave`));
});
