// "Open" actions on the PC: the installed apps listed, the target checked again, and how each kind opens
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { listApps, checkTarget, openTarget, readDesktopEntry } = require('../open-targets');

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libreshard-open-'));
  const write = (rel, text = '') => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  return { dir, write, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const entry = (lines) => ['[Desktop Entry]', 'Type=Application', 'Exec=app %U', ...lines].join('\n');

test('a .desktop file gives its name in the language asked, and whether it is hidden', () => {
  const t = tmp();
  try {
    const f = t.write('a.desktop', [
      '# comment', '[Desktop Entry]', 'Type=Application', 'Name=Files', 'Name[es]=Archivos', 'Name[pt_BR]=Arquivos BR', 'Exec=nautilus',
      '[Desktop Action new]', 'Name=New window', 'NoDisplay=true',
    ].join('\n'));
    assert.deepEqual(readDesktopEntry(f, 'es-ES', null), { name: 'Archivos', hidden: false });
    assert.deepEqual(readDesktopEntry(f, 'pt-BR', null), { name: 'Arquivos BR', hidden: false });
    assert.deepEqual(readDesktopEntry(f, 'fr', null), { name: 'Files', hidden: false }, 'other sections are ignored');
    assert.equal(readDesktopEntry(t.write('b.desktop', entry(['Name=B', 'NoDisplay=true'])), 'en').hidden, true);
    assert.equal(readDesktopEntry(t.write('c.desktop', entry(['Name=C', 'OnlyShowIn=KDE;'])), 'en', 'gnome').hidden, true);
    assert.equal(readDesktopEntry(t.write('d.desktop', entry(['Name=D', 'NotShowIn=GNOME;'])), 'en', 'gnome').hidden, true);
    assert.equal(readDesktopEntry(t.write('e.desktop', entry(['Name=E', 'OnlyShowIn=GNOME;'])), 'en', 'gnome').hidden, false);
    assert.equal(readDesktopEntry(t.write('f.desktop', '[Desktop Entry]\nType=Link\nName=F\nURL=https://x'), 'en'), null, 'only applications');
    assert.equal(readDesktopEntry(path.join(t.dir, 'none.desktop'), 'en'), null);
  } finally { t.cleanup(); }
});

test('Linux: apps come from the XDG folders, the user\'s own first, without hidden ones, sorted', () => {
  const t = tmp();
  try {
    const home = path.join(t.dir, 'home', 'applications');
    const sys = path.join(t.dir, 'usr', 'applications');
    t.write('home/applications/org.gimp.desktop', entry(['Name=GIMP (mine)']));
    t.write('usr/applications/org.gimp.desktop', entry(['Name=GIMP']));
    t.write('usr/applications/blender.desktop', entry(['Name=Blender']));
    t.write('usr/applications/hidden.desktop', entry(['Name=Helper', 'NoDisplay=true']));
    t.write('usr/applications/readme.txt', 'not an app');
    const env = { XDG_DATA_HOME: path.join(t.dir, 'home'), XDG_DATA_DIRS: [path.join(t.dir, 'missing'), path.join(t.dir, 'usr')].join(path.delimiter) };
    // Flatpak and Snap folders on the machine running the tests are left out of the comparison
    const apps = listApps({ platform: 'linux', env, lang: 'en' }).filter((a) => a.target.startsWith(t.dir));
    assert.deepEqual(apps, [
      { name: 'Blender', target: path.join(sys, 'blender.desktop') },
      { name: 'GIMP (mine)', target: path.join(home, 'org.gimp.desktop') },
    ]);
  } finally { t.cleanup(); }
});

test('Windows: Start menu shortcuts to programs, without uninstallers or documents, one per name', () => {
  const t = tmp();
  try {
    const all = path.join(t.dir, 'all', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const mine = path.join(t.dir, 'me', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const lnk = { 'OBS Studio.lnk': 'C:\\Program Files\\obs\\obs64.exe', 'Remove Tool.lnk': 'C:\\Tool\\unins000.exe', 'Manual.lnk': 'C:\\Tool\\manual.pdf' };
    for (const name of Object.keys(lnk)) t.write(path.relative(t.dir, path.join(all, 'Tools', name)));
    t.write(path.relative(t.dir, path.join(all, 'Uninstall Thing.lnk')));
    t.write(path.relative(t.dir, path.join(mine, 'Some Game.url')), '[InternetShortcut]\nURL=steam://rungameid/1');
    t.write(path.relative(t.dir, path.join(mine, 'obs studio.lnk')));
    const readShortcutLink = (file) => ({ target: lnk[path.basename(file)] || 'C:\\other\\app.exe' });
    const apps = listApps({ platform: 'win32', env: { ProgramData: path.join(t.dir, 'all'), APPDATA: path.join(t.dir, 'me') }, readShortcutLink, lang: 'en' });
    assert.deepEqual(apps, [
      { name: 'OBS Studio', target: path.join(all, 'Tools', 'OBS Studio.lnk'), icon: 'C:\\Program Files\\obs\\obs64.exe' },
      { name: 'Some Game', target: path.join(mine, 'Some Game.url') },
    ]);
  } finally { t.cleanup(); }
});

test('the target is checked again before opening: it must exist and be of its kind', () => {
  const t = tmp();
  try {
    const file = t.write('notes.txt', 'hi');
    const lnk = t.write('OBS.lnk');
    const desktopFile = t.write('share/applications/gimp.desktop', entry(['Name=GIMP']));
    const stray = t.write('elsewhere/evil.desktop', entry(['Name=Evil']));
    const linux = { platform: 'linux', env: { XDG_DATA_HOME: path.join(t.dir, 'share'), XDG_DATA_DIRS: '' } };
    assert.equal(checkTarget({ kind: 'url', target: 'https://example.com' }), null);
    assert.equal(checkTarget({ kind: 'url', target: 'file:///etc/passwd' }), 'invalid');
    assert.equal(checkTarget({ kind: 'file', target: file }), null);
    assert.equal(checkTarget({ kind: 'file', target: t.dir }), 'missing', 'a folder is not a file');
    assert.equal(checkTarget({ kind: 'folder', target: t.dir }), null);
    assert.equal(checkTarget({ kind: 'folder', target: file }), 'missing');
    assert.equal(checkTarget({ kind: 'file', target: path.join(t.dir, 'gone.txt') }), 'missing');
    assert.equal(checkTarget({ kind: 'file', target: 'notes.txt' }), 'invalid', 'never relative');
    assert.equal(checkTarget({ kind: 'app', target: lnk }, { platform: 'win32' }), null);
    assert.equal(checkTarget({ kind: 'app', target: file }, { platform: 'win32' }), 'invalid', 'a program is a shortcut or an .exe');
    assert.equal(checkTarget({ kind: 'app', target: desktopFile }, linux), null);
    assert.equal(checkTarget({ kind: 'app', target: stray }, linux), 'invalid', 'a .desktop file outside the app folders');
    assert.equal(checkTarget({ kind: 'app', target: lnk }, { platform: 'darwin' }), 'invalid');
  } finally { t.cleanup(); }
});

test('each kind opens its own way, with nothing added, and failures come back as a reason', async () => {
  const t = tmp();
  try {
    const file = t.write('notes.txt', 'hi');
    const desktopFile = t.write('share/applications/gimp.desktop', entry(['Name=GIMP']));
    const calls = [];
    let openPathAnswer = '';
    let gioEnds = (child) => child.emit('exit', 0, null);
    const shell = {
      openExternal: async (url) => { calls.push(['openExternal', url]); },
      openPath: async (p) => { calls.push(['openPath', p]); return openPathAnswer; },
    };
    const spawn = (cmd, args, opts) => {
      calls.push(['spawn', cmd, args, opts]);
      const child = new EventEmitter();
      child.kill = () => calls.push(['kill']);
      child.unref = () => {};
      setImmediate(() => gioEnds(child));
      return child;
    };
    const linux = { platform: 'linux', env: { XDG_DATA_HOME: path.join(t.dir, 'share'), XDG_DATA_DIRS: '' }, shell, spawn };
    const win = { platform: 'win32', env: {}, shell, spawn };

    assert.deepEqual(await openTarget({ kind: 'url', target: 'https://example.com/' }, win), { ok: true });
    assert.deepEqual(await openTarget({ kind: 'file', target: file }, win), { ok: true });
    assert.deepEqual(await openTarget({ kind: 'app', target: desktopFile }, linux), { ok: true });
    // No pipes: the app inherits gio's stdio, and a pipe closed under it would kill it (SIGPIPE)
    assert.deepEqual(calls, [['openExternal', 'https://example.com/'], ['openPath', file],
      ['spawn', 'gio', ['launch', desktopFile], { stdio: 'ignore', detached: true }]]);

    calls.length = 0;
    openPathAnswer = 'No application is associated';
    assert.deepEqual(await openTarget({ kind: 'file', target: file }, win), { ok: false, reason: 'failed' });
    gioEnds = (child) => child.emit('exit', 2, null);
    assert.deepEqual(await openTarget({ kind: 'app', target: desktopFile }, linux), { ok: false, reason: 'failed' });
    gioEnds = (child) => child.emit('error', Object.assign(new Error('spawn gio ENOENT'), { code: 'ENOENT' }));
    assert.deepEqual(await openTarget({ kind: 'app', target: desktopFile }, linux), { ok: false, reason: 'failed' });
    gioEnds = () => {}; // never exits: given up on, and stopped
    assert.deepEqual(await openTarget({ kind: 'app', target: desktopFile }, { ...linux, launchTimeoutMs: 20 }), { ok: false, reason: 'failed' });
    assert.deepEqual(calls.at(-1), ['kill']);
    const handed = calls.length;
    assert.deepEqual(await openTarget({ kind: 'file', target: path.join(t.dir, 'gone.txt') }, win), { ok: false, reason: 'missing' });
    assert.equal(calls.length, handed, 'what is missing is not handed to the system');
  } finally { t.cleanup(); }
});
