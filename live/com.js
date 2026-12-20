// COM and WinRT through koffi (Windows only, loaded lazily): just what live data needs to call
// methods by their place in an object's vtable, release objects and read WinRT strings.
// Every object a caller gets is released by the caller (release(), or a scope()).

let api = null;

// HRESULT failures keep their code, so callers can tell "no device" from a real error
class ComError extends Error {
  constructor(hr, where) {
    super(`HRESULT 0x${(hr >>> 0).toString(16)} at ${where}`);
    this.hr = hr >>> 0;
  }
}

function load() {
  if (api) return api;
  const koffi = require('koffi');
  const ole32 = koffi.load('ole32.dll');
  const combase = koffi.load('combase.dll');
  koffi.struct('LS_GUID', { a: 'uint32_t', b: 'uint16_t', c: 'uint16_t', d: koffi.array('uint8_t', 8) });
  const CoInitializeEx = ole32.func('long __stdcall CoInitializeEx(void *, uint32_t)');
  const CoCreateInstance = ole32.func('long __stdcall CoCreateInstance(LS_GUID *, void *, uint32_t, LS_GUID *, _Out_ void **)');
  const RoInitialize = combase.func('long __stdcall RoInitialize(int)');
  const WindowsCreateString = combase.func('long __stdcall WindowsCreateString(const char16_t *, uint32_t, _Out_ void **)');
  const WindowsDeleteString = combase.func('long __stdcall WindowsDeleteString(void *)');
  const WindowsGetStringRawBuffer = combase.func('const char16_t * __stdcall WindowsGetStringRawBuffer(void *, _Out_ uint32_t *)');
  const RoGetActivationFactory = combase.func('long __stdcall RoGetActivationFactory(void *, LS_GUID *, _Out_ void **)');

  const protos = new Map();
  // Calls method `index` of a COM object; `sig` is its prototype without the object itself, such as
  // 'long (_Out_ float *)'. Throws a ComError on a failed HRESULT; returns the HRESULT otherwise.
  function call(obj, index, sig, ...args) {
    if (!obj) throw new Error('No COM object');
    let proto = protos.get(sig);
    if (!proto) {
      const [, result, params] = /^(\S+) \((.*)\)$/.exec(sig);
      proto = koffi.proto(`${result} __stdcall LS_COM_${protos.size}(void *${params ? ', ' + params : ''})`);
      protos.set(sig, proto);
    }
    const vtable = koffi.decode(obj, 'void *');
    const fn = koffi.decode(vtable, index * koffi.sizeof('void *'), 'void *');
    const hr = koffi.call(fn, proto, obj, ...args);
    // Only an HRESULT ('long') can fail; Release answers a count
    if (sig.startsWith('long ') && hr < 0) throw new ComError(hr, `vtable ${index}`);
    return hr;
  }

  const release = (obj) => { if (obj) call(obj, 2, 'uint32_t ()'); };
  // A method that gives back one object (or null)
  const getObject = (obj, index) => { const out = [null]; call(obj, index, 'long (_Out_ void **)', out); return out[0]; };
  // A method that gives back an HSTRING, read as text and freed
  function getString(obj, index) {
    const out = [null];
    call(obj, index, 'long (_Out_ void **)', out);
    if (!out[0]) return '';
    try { return WindowsGetStringRawBuffer(out[0], [0]) || ''; } finally { WindowsDeleteString(out[0]); }
  }
  function queryInterface(obj, iid) {
    const out = [null];
    call(obj, 0, 'long (LS_GUID *, _Out_ void **)', guid(iid), out);
    return out[0];
  }
  // A WinRT class's factory or statics, by the class name and the interface wanted
  function factory(name, iid) {
    const hs = [null];
    if (WindowsCreateString(name, name.length, hs) < 0) throw new Error('WindowsCreateString failed');
    try {
      const out = [null];
      const hr = RoGetActivationFactory(hs[0], guid(iid), out);
      if (hr < 0) throw new ComError(hr, name);
      return out[0];
    } finally { WindowsDeleteString(hs[0]); }
  }
  function create(clsid, iid) {
    const out = [null];
    const hr = CoCreateInstance(guid(clsid), null, 1 /* CLSCTX_INPROC_SERVER */, guid(iid), out);
    if (hr < 0) throw new ComError(hr, 'CoCreateInstance');
    return out[0];
  }
  // Joins the thread's apartment. A thread that already has one (Electron's main thread may) answers
  // RPC_E_CHANGED_MODE, which is fine: COM and WinRT are already usable there.
  function init() {
    CoInitializeEx(null, 0 /* COINIT_MULTITHREADED */);
    RoInitialize(1 /* RO_INIT_MULTITHREADED */);
  }
  // The bytes behind a pointer
  const bytes = (ptr, length) => Buffer.from(koffi.decode(ptr, koffi.array('uint8_t', length)));

  api = { call, release, getObject, getString, queryInterface, factory, create, init, bytes };
  return api;
}

// '5CDF2C82-841E-4546-9722-0CF74078229A' → the GUID struct
function guid(s) {
  const h = s.replace(/[{}-]/g, '');
  return { a: parseInt(h.slice(0, 8), 16), b: parseInt(h.slice(8, 12), 16), c: parseInt(h.slice(12, 16), 16), d: [...Buffer.from(h.slice(16), 'hex')] };
}

// Collects objects and releases them all at the end: scope((keep) => { const x = keep(...); … })
async function scope(fn) {
  const c = load();
  const held = [];
  const keep = (obj) => { if (obj) held.push(obj); return obj; };
  try { return await fn(keep, c); } finally {
    for (const obj of held.reverse()) { try { c.release(obj); } catch { /* already gone */ } }
  }
}

module.exports = { load, scope, guid, ComError };
