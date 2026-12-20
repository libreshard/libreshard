// "Open" actions: the installed apps the PC window lists, and opening what the user picked.
//
// What an action opens is only ever chosen in the PC window (from this list or a file dialog, or a
// web address typed there), never by a shard or the tablet, and it opens with nothing added:
//   - Windows: a Start menu shortcut (.lnk, or .url such as a Steam game), an .exe, a file or a
//     folder, with shell.openPath (as if it were double-clicked); a web page with shell.openExternal.
//   - Linux: an app is its .desktop file, launched with `gio launch <file>`, a fixed command whose
//     only argument is a .desktop file from the folders listed here (shell.openPath would open it in
//     a text editor); files and folders with shell.openPath; web pages with shell.openExternal.
// The target is checked again right before opening: it must still exist and be of its kind.
//
// Electron (shell, app) and child_process are passed in, so the tests run without them.
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN_APP = /\.(lnk|url|exe)$/i;
// Start menu entries that aren't the app itself
const NOT_AN_APP = /uninstall|desinstal|désinstal|deinstall/i;
const MAX_APPS = 2000;
const MAX_DEPTH = 4;

// Where the Start menu's shortcuts live (all users and this user)
function startMenuDirs(env) {
  return [
    env.ProgramData && path.join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    env.APPDATA && path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ].filter(Boolean);
}

// Where .desktop files live, in XDG order (the user's own first, so they win), plus Flatpak and Snap
function desktopDirs(env, home = os.homedir()) {
  const dataHome = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  // path.delimiter is ':' on Linux; using it lets the tests run on Windows too
  const dataDirs = (env.XDG_DATA_DIRS || ['/usr/local/share', '/usr/share'].join(path.delimiter)).split(path.delimiter).filter((d) => path.isAbsolute(d));
  const dirs = [dataHome, ...dataDirs, path.join(home, '.local/share/flatpak/exports/share'), '/var/lib/flatpak/exports/share']
    .map((d) => path.join(d, 'applications'));
  dirs.push('/var/lib/snapd/desktop/applications');
  return [...new Set(dirs)];
}

// Every file under a folder with one of the extensions, not following links into other folders
function walk(dir, test, depth = 0, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (out.length >= MAX_APPS) break;
    const full = path.join(dir, e.name);
    if (e.isDirectory() && depth < MAX_DEPTH) walk(full, test, depth + 1, out);
    else if ((e.isFile() || e.isSymbolicLink()) && test(e.name)) out.push(full);
  }
  return out;
}

// A .desktop file's [Desktop Entry]: { name, hidden } in the given language, or null if it isn't an app
function readDesktopEntry(file, lang, desktop) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const values = {};
  let inEntry = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) { inEntry = line === '[Desktop Entry]'; continue; }
    if (!inEntry || !line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) values[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  if (values.Type !== 'Application' || !values.Exec) return null;
  const listed = (key) => (values[key] || '').toLowerCase().split(';').filter(Boolean);
  const hidden = values.NoDisplay === 'true' || values.Hidden === 'true' ||
    (!!desktop && listed('OnlyShowIn').length > 0 && !listed('OnlyShowIn').includes(desktop)) ||
    (!!desktop && listed('NotShowIn').includes(desktop));
  const base = lang.split(/[-_]/)[0];
  const name = values[`Name[${lang.replace('-', '_')}]`] || values[`Name[${base}]`] || values.Name;
  return name ? { name, hidden } : null;
}

// The installed apps: [{ name, target, icon? }], sorted by name. `icon` is the file to take a
// shortcut's picture from (its own icon file, or the program it points to): Windows gives every
// .lnk the same blank page otherwise. Read each time (no cache): the list is
// only asked for when the user opens the picker.
function listApps({ platform = process.platform, env = process.env, readShortcutLink, lang = 'en', desktop = null } = {}) {
  const seen = new Map();
  if (platform === 'win32') {
    for (const dir of startMenuDirs(env)) {
      for (const file of walk(dir, (n) => /\.(lnk|url)$/i.test(n))) {
        const name = path.basename(file).replace(/\.(lnk|url)$/i, '');
        if (NOT_AN_APP.test(name)) continue;
        let icon = null;
        if (/\.lnk$/i.test(file) && readShortcutLink) {
          // A shortcut to an uninstaller, or to a document rather than a program, isn't an app
          let link;
          try { link = readShortcutLink(file) || {}; } catch { continue; }
          const target = link.target || '';
          const base = path.win32.basename(target); // a Windows path, also when the tests run elsewhere
          if (NOT_AN_APP.test(base) || /^unins\d*\.exe$/i.test(base)) continue;
          if (target && !/\.(exe|com|bat|cmd|msc|cpl)$/i.test(target)) continue;
          // An icon inside a DLL needs its index, which getFileIcon can't take: the program then
          icon = [link.icon, target].find((f) => f && path.win32.isAbsolute(f) && /\.(ico|exe)$/i.test(f)) || null;
        }
        const key = name.toLowerCase();
        if (!seen.has(key)) seen.set(key, icon ? { name, target: file, icon } : { name, target: file });
      }
    }
  } else if (platform === 'linux') {
    const ids = new Set();
    for (const dir of desktopDirs(env)) {
      for (const file of walk(dir, (n) => n.endsWith('.desktop'))) {
        // The same file id in a later folder is shadowed by the earlier one (XDG)
        const id = path.relative(dir, file).split(path.sep).join('-');
        if (ids.has(id)) continue;
        ids.add(id);
        const entry = readDesktopEntry(file, lang, desktop);
        if (!entry || entry.hidden) continue;
        const key = entry.name.toLowerCase();
        if (!seen.has(key)) seen.set(key, { name: entry.name, target: file });
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, lang));
}

// Whether a target may be opened as that kind now. Returns null when it may, or a reason.
function checkTarget(open, { platform = process.platform, env = process.env } = {}) {
  if (open.kind === 'url') {
    let u;
    try { u = new URL(open.target); } catch { return 'invalid'; }
    return ['http:', 'https:'].includes(u.protocol) ? null : 'invalid';
  }
  if (!path.isAbsolute(open.target)) return 'invalid';
  let st;
  try { st = fs.statSync(open.target); } catch { return 'missing'; }
  if (open.kind === 'folder') return st.isDirectory() ? null : 'missing';
  if (!st.isFile()) return 'missing';
  if (open.kind === 'app') {
    if (platform === 'win32') return WIN_APP.test(open.target) ? null : 'invalid';
    if (platform === 'linux') {
      if (!open.target.endsWith('.desktop')) return 'invalid';
      const real = path.resolve(open.target);
      const inside = desktopDirs(env).some((d) => real.startsWith(path.resolve(d) + path.sep));
      return inside ? null : 'invalid';
    }
    return 'invalid';
  }
  return null;
}

// `gio launch <file>` starts the app and exits. The app inherits gio's stdin, stdout and stderr, so
// gio gets none: with pipes (execFile) the call waited until the app closed them, and once the call
// gave up and closed its end, the app died of SIGPIPE at its next write to the terminal. gio's own
// exit status is the answer; the app it started is left alone.
const LAUNCH_TIMEOUT_MS = 15000;
function launchDesktopFile(file, { spawn, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn('gio', ['launch', file], { stdio: 'ignore', detached: true });
    const timer = setTimeout(() => { child.kill(); reject(new Error('gio launch timed out')); }, timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(); else reject(new Error('gio launch exited with ' + code));
    });
    child.unref();
  });
}

// Opens it. Resolves { ok: true } or { ok: false, reason: 'invalid' | 'missing' | 'failed' }.
async function openTarget(open, { platform = process.platform, env = process.env, shell, spawn, launchTimeoutMs = LAUNCH_TIMEOUT_MS } = {}) {
  const bad = checkTarget(open, { platform, env });
  if (bad) return { ok: false, reason: bad };
  try {
    if (open.kind === 'url') {
      await shell.openExternal(open.target);
    } else if (open.kind === 'app' && platform === 'linux') {
      await launchDesktopFile(open.target, { spawn, timeoutMs: launchTimeoutMs });
    } else {
      const error = await shell.openPath(open.target);
      if (error) return { ok: false, reason: 'failed' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

module.exports = { listApps, checkTarget, openTarget, readDesktopEntry, desktopDirs, startMenuDirs };
