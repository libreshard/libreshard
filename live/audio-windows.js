// Audio on Windows (0.8.2): per-app volume, the default output and the microphone's mute, through
// Core Audio with koffi (live/com.js). Checked in the spike (plan §9, 2026-12-22): listing every
// session takes ~10 ms, switching the output 45–65 ms, the microphone ~5 ms.
// - Apps: the audio sessions of every active output, grouped by executable (a program may have
//   several, on several outputs); the system sounds and LibreShard's own sessions are left out.
//   Windows remembers a program's volume, as with its volume mixer.
// - Output: IPolicyConfig (undocumented, used by EarTrumpet and SoundSwitch), for the console and
//   multimedia roles, as "Set as default" in Settings does; the communications device stays.
// - Microphone: the default capture devices for the console and communications roles (often the
//   same one), muted or unmuted together.
const path = require('path');
const { scope, guid, ComError } = require('./com');

const CLSID_MMDeviceEnumerator = 'BCDE0395-E52F-467C-8E3D-C4579291692E';
const IID_IMMDeviceEnumerator = 'A95664D2-9614-4F35-A746-DE8DB63617E6';
const IID_IAudioEndpointVolume = '5CDF2C82-841E-4546-9722-0CF74078229A';
const IID_IAudioSessionManager2 = '77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F';
const IID_IAudioSessionControl2 = 'BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D';
const IID_ISimpleAudioVolume = '87CE5498-68D6-44E5-9215-6DA47EF883D8';
const CLSID_PolicyConfigClient = '870AF99C-171D-4F9E-AF0D-E63DF40C2BC9';
const IID_IPolicyConfig = 'F8679F50-850A-41CF-9C72-430F290290C8';
const PKEY_Device_FriendlyName = { fmtid: 'A45C254E-DF1C-4EFD-8020-67D146A850E0', pid: 14 };
const E_NOTFOUND = 0x80070490;
const RENDER = 0;
const CAPTURE = 1;
const ROLE = { console: 0, multimedia: 1, communications: 2 };
const NAME_MAX = 100;

let native = null;
// What COM alone doesn't give: freeing callee strings, a process's executable and its description
function nativeApi() {
  if (native) return native;
  const koffi = require('koffi');
  const ole32 = koffi.load('ole32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const version = koffi.load('version.dll');
  koffi.struct('LS_PROPERTYKEY', { fmtid: 'LS_GUID', pid: 'uint32_t' });
  native = {
    koffi,
    CoTaskMemFree: ole32.func('void __stdcall CoTaskMemFree(void *)'),
    PropVariantClear: ole32.func('long __stdcall PropVariantClear(void *)'),
    OpenProcess: kernel32.func('void * __stdcall OpenProcess(uint32_t, int, uint32_t)'),
    CloseHandle: kernel32.func('int __stdcall CloseHandle(void *)'),
    QueryFullProcessImageNameW: kernel32.func('int __stdcall QueryFullProcessImageNameW(void *, uint32_t, void *, _Inout_ uint32_t *)'),
    GetFileVersionInfoSizeW: version.func('uint32_t __stdcall GetFileVersionInfoSizeW(const char16_t *, void *)'),
    GetFileVersionInfoW: version.func('int __stdcall GetFileVersionInfoW(const char16_t *, uint32_t, uint32_t, void *)'),
    VerQueryValueW: version.func('int __stdcall VerQueryValueW(void *, const char16_t *, _Out_ void **, _Out_ uint32_t *)'),
  };
  return native;
}

// A string the callee allocated: read, then freed
function takeString(n, p) {
  if (!p) return '';
  try { return n.koffi.decode(p, 'char16_t', -1); } finally { n.CoTaskMemFree(p); }
}

// The full path of a process's executable, or '' (a process of another user or gone)
function exePath(n, pid) {
  if (!pid) return '';
  const h = n.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid);
  if (!h) return '';
  try {
    const buf = Buffer.alloc(2048);
    const len = [1024];
    return n.QueryFullProcessImageNameW(h, 0, buf, len) ? buf.toString('utf16le', 0, len[0] * 2) : '';
  } finally { n.CloseHandle(h); }
}

// The program's own name ("Spotify", "Opera Internet Browser") from its version information, or ''
function description(n, file) {
  try {
    const size = n.GetFileVersionInfoSizeW(file, null);
    if (!size) return '';
    const data = Buffer.alloc(size);
    if (!n.GetFileVersionInfoW(file, 0, size, data)) return '';
    const p = [null];
    const len = [0];
    // The first language the file lists, then US English in Unicode as a fallback
    const langs = [];
    if (n.VerQueryValueW(data, '\\VarFileInfo\\Translation', p, len) && len[0] >= 4) {
      const t = n.koffi.decode(p[0], n.koffi.array('uint16_t', 2));
      langs.push(t[0].toString(16).padStart(4, '0') + t[1].toString(16).padStart(4, '0'));
    }
    langs.push('040904b0');
    for (const lang of langs) {
      if (n.VerQueryValueW(data, `\\StringFileInfo\\${lang}\\FileDescription`, p, len) && len[0] > 1) {
        const text = n.koffi.decode(p[0], 'char16_t', -1).trim();
        if (text) return text;
      }
    }
  } catch { /* no version information */ }
  return '';
}

const baseName = (exe) => exe.replace(/\.exe$/i, '');

// - self: the executable names to leave out (LibreShard's own sounds have their own setting)
function createWindowsAudio({ self = [path.basename(process.execPath)] } = {}) {
  // audiodg.exe: Windows' own audio engine, which some audio software routes through
  const selfSet = new Set([...self, 'audiodg.exe'].map((x) => x.toLowerCase()));
  const names = new Map(); // executable path → its name (descriptions don't change while it runs)
  let enumerator = null;

  // Runs fn(c, n, keep) with COM ready; every object kept is released at the end
  const withCom = (fn) => scope(async (keep, c) => {
    const n = nativeApi();
    if (!enumerator) {
      c.init();
      enumerator = c.create(CLSID_MMDeviceEnumerator, IID_IMMDeviceEnumerator);
    }
    return fn(c, n, keep);
  });

  function deviceId(c, n, dev) {
    const out = [null];
    c.call(dev, 5, 'long (_Out_ void **)', out); // IMMDevice::GetId
    return takeString(n, out[0]);
  }

  function friendlyName(c, n, dev, keep) {
    const store = [null];
    c.call(dev, 4, 'long (uint32_t, _Out_ void **)', 0 /* STGM_READ */, store); // OpenPropertyStore
    keep(store[0]);
    const pv = Buffer.alloc(24); // PROPVARIANT
    c.call(store[0], 5, 'long (LS_PROPERTYKEY *, void *)', { fmtid: guid(PKEY_Device_FriendlyName.fmtid), pid: PKEY_Device_FriendlyName.pid }, pv);
    try {
      const p = n.koffi.decode(pv, 8, 'void *');
      return pv.readUInt16LE(0) === 31 /* VT_LPWSTR */ && p ? n.koffi.decode(p, 'char16_t', -1).slice(0, NAME_MAX) : '';
    } finally { n.PropVariantClear(pv); }
  }

  // The default device of a flow and role, or null when there's none
  function defaultDevice(c, flow, role, keep) {
    const out = [null];
    try { c.call(enumerator, 4, 'long (int, int, _Out_ void **)', flow, role, out); } catch (e) {
      if (e instanceof ComError && e.hr === E_NOTFOUND) return null;
      throw e;
    }
    return keep(out[0]);
  }

  // The active devices of a flow
  function devices(c, flow, keep) {
    const col = [null];
    c.call(enumerator, 3, 'long (int, uint32_t, _Out_ void **)', flow, 1 /* DEVICE_STATE_ACTIVE */, col);
    keep(col[0]);
    const count = [0];
    c.call(col[0], 3, 'long (_Out_ uint32_t *)', count);
    const out = [];
    for (let i = 0; i < count[0]; i++) {
      const d = [null];
      c.call(col[0], 4, 'long (uint32_t, _Out_ void **)', i, d);
      out.push(keep(d[0]));
    }
    return out;
  }

  function activate(c, dev, iid, keep) {
    const out = [null];
    c.call(dev, 3, 'long (LS_GUID *, uint32_t, void *, _Out_ void **)', guid(iid), 1, null, out);
    return keep(out[0]);
  }

  // Every program's sessions on every active output: Map lowercased exe → { exe, name, volumes: [ISimpleAudioVolume] }
  function sessions(c, n, keep) {
    const byExe = new Map();
    for (const dev of devices(c, RENDER, keep)) {
      const mgr = activate(c, dev, IID_IAudioSessionManager2, keep);
      const en = [null];
      c.call(mgr, 5, 'long (_Out_ void **)', en); // GetSessionEnumerator
      keep(en[0]);
      const count = [0];
      c.call(en[0], 3, 'long (_Out_ int *)', count);
      for (let i = 0; i < count[0]; i++) {
        const ctl = [null];
        c.call(en[0], 4, 'long (int, _Out_ void **)', i, ctl);
        keep(ctl[0]);
        const state = [0];
        c.call(ctl[0], 3, 'long (_Out_ int *)', state);
        if (state[0] === 2 /* expired */) continue;
        const ctl2 = keep(c.queryInterface(ctl[0], IID_IAudioSessionControl2));
        if (c.call(ctl2, 15, 'long ()') === 0) continue; // IsSystemSoundsSession: S_OK for the system sounds
        const pid = [0];
        try { c.call(ctl2, 14, 'long (_Out_ uint32_t *)', pid); } catch { continue; } // a session of several processes
        const file = exePath(n, pid[0]);
        if (!file) continue;
        const exe = path.win32.basename(file);
        if (selfSet.has(exe.toLowerCase())) continue;
        if (!names.has(file)) names.set(file, (description(n, file) || baseName(exe)).slice(0, NAME_MAX));
        const key = exe.toLowerCase();
        const entry = byExe.get(key) || { exe, name: names.get(file), volumes: [] };
        entry.volumes.push(keep(c.queryInterface(ctl[0], IID_ISimpleAudioVolume)));
        byExe.set(key, entry);
      }
    }
    return byExe;
  }

  const levelOf = (c, vol) => {
    const level = [0];
    c.call(vol, 4, 'long (_Out_ float *)', level); // GetMasterVolume
    return Math.round(level[0] * 100);
  };

  // The default microphones (console and communications), each once
  function mics(c, n, keep) {
    const out = new Map();
    for (const role of [ROLE.console, ROLE.communications]) {
      const dev = defaultDevice(c, CAPTURE, role, keep);
      if (dev) { const id = deviceId(c, n, dev); if (!out.has(id)) out.set(id, activate(c, dev, IID_IAudioEndpointVolume, keep)); }
    }
    return [...out.values()];
  }
  const isMuted = (c, vol) => { const m = [0]; c.call(vol, 15, 'long (_Out_ int *)', m); return !!m[0]; };

  return {
    name: 'windows-core-audio',
    // What the action states need, in one go: { apps: { exe (lowercased): level 0–100 }, output: id
    // or null, mic: { muted } or null }
    snapshot: () => withCom((c, n, keep) => {
      const apps = {};
      for (const [key, e] of sessions(c, n, keep)) apps[key] = Math.max(...e.volumes.map((v) => levelOf(c, v)));
      const out = defaultDevice(c, RENDER, ROLE.multimedia, keep);
      const m = mics(c, n, keep);
      return { apps, output: out ? deviceId(c, n, out) : null, mic: m.length ? { muted: m.every((v) => isMuted(c, v)) } : null };
    }),
    // The programs with sound now, for the PC to pick from: [{ exe, name }] by name
    apps: () => withCom((c, n, keep) => [...sessions(c, n, keep).values()].map(({ exe, name }) => ({ exe, name }))
      .sort((a, b) => a.name.localeCompare(b.name))),
    // Sets a program's volume (0–100) on all its sessions. { ok } or { ok: false, reason: 'not-playing' }
    setAppVolume: (exe, level) => withCom((c, n, keep) => {
      const e = sessions(c, n, keep).get(String(exe).toLowerCase());
      if (!e) return { ok: false, reason: 'not-playing' };
      const v = Math.max(0, Math.min(100, level)) / 100;
      for (const vol of e.volumes) c.call(vol, 3, 'long (float, void *)', v, null); // SetMasterVolume
      return { ok: true };
    }),
    // The active outputs: [{ id, name, default }]
    outputs: () => withCom((c, n, keep) => {
      const def = defaultDevice(c, RENDER, ROLE.multimedia, keep);
      const defId = def ? deviceId(c, n, def) : null;
      return devices(c, RENDER, keep).map((d) => {
        const id = deviceId(c, n, d);
        return { id, name: friendlyName(c, n, d, keep) || id, default: id === defId };
      });
    }),
    // Makes an output the default. { ok } or { ok: false, reason: 'no-device' } when it isn't active
    setOutput: (id) => withCom((c, n, keep) => {
      if (!devices(c, RENDER, keep).some((d) => deviceId(c, n, d) === id)) return { ok: false, reason: 'no-device' };
      const policy = keep(c.create(CLSID_PolicyConfigClient, IID_IPolicyConfig));
      for (const role of [ROLE.console, ROLE.multimedia]) c.call(policy, 13, 'long (const char16_t *, int)', id, role); // SetDefaultEndpoint
      return { ok: true };
    }),
    // Mutes the microphone, or unmutes it if it was muted. { ok, muted } or { ok: false, reason: 'no-device' }
    toggleMic: () => withCom((c, n, keep) => {
      const m = mics(c, n, keep);
      if (!m.length) return { ok: false, reason: 'no-device' };
      const mute = !m.every((v) => isMuted(c, v));
      for (const vol of m) c.call(vol, 14, 'long (int, void *)', mute ? 1 : 0, null); // SetMute
      return { ok: true, muted: mute };
    }),
  };
}

module.exports = { createWindowsAudio };
