// GPU use on Windows (0.8.2), for live data's system.gpu: the "GPU Engine" performance counters
// (PDH), grouped like Task Manager. Each engine of an adapter (3D, copy, video decode…) adds up the
// use of every process; the GPU's use is its busiest engine. Checked in the spike (plan §9,
// 2026-12-22): the first collect takes 200–270 ms, then 1–3 ms each.
// The adapter is picked once per watch with DXGI: the one with the most dedicated memory that isn't
// a software one ("Microsoft Basic Render Driver"), so a desktop with a graphics card and an
// integrated one shows the card.
const { load, guid } = require('./com');

const COUNTER = '\\GPU Engine(*)\\Utilization Percentage';
const PDH_MORE_DATA = 0x800007d2;
const PDH_FMT_DOUBLE = 0x200;
const PDH_FMT_NOCAP100 = 0x8000;
const ITEM = 24; // PDH_FMT_COUNTERVALUE_ITEM_W: { LPWSTR name; { DWORD status; double value } }
const DESC1 = 312; // DXGI_ADAPTER_DESC1
const DXGI_ADAPTER_FLAG_SOFTWARE = 2;
const MAX_ADAPTERS = 16;
// pid_1234_luid_0x00000000_0x0000D1B4_phys_0_eng_0_engtype_3D
const INSTANCE = /luid_(0x[0-9a-f]{8}_0x[0-9a-f]{8})_phys_(\d+)_eng_(\d+)_engtype_/i;

// The use of one adapter (its LUID as PDH writes it, lowercase) from the counter's items:
// [{ name, status, value }] → 0–100, or null when the adapter has no engine there
function adapterUse(items, luid) {
  const engines = new Map();
  for (const it of items) {
    if (it.status !== 0 && it.status !== 1) continue; // PDH_CSTATUS_VALID_DATA, PDH_CSTATUS_NEW_DATA
    const m = INSTANCE.exec(it.name);
    if (!m || m[1].toLowerCase() !== luid) continue;
    const key = `${m[2]}/${m[3]}`;
    engines.set(key, (engines.get(key) || 0) + (Number.isFinite(it.value) ? it.value : 0));
  }
  if (!engines.size) return null;
  return Math.round(Math.max(0, Math.min(100, Math.max(...engines.values()))));
}

// The adapter to show: [{ luid, dedicated, software }] → its luid, or null
function pickAdapter(adapters) {
  const real = adapters.filter((a) => !a.software);
  if (!real.length) return null;
  return real.reduce((best, a) => (a.dedicated > best.dedicated ? a : best)).luid;
}

function createWindowsGpu() {
  let pdh = null;
  let query = null;
  let counter = null;
  let luid; // undefined: not picked yet; null: no adapter to show
  let sampled = false;

  function api() {
    if (pdh) return pdh;
    const koffi = require('koffi');
    load(); // defines LS_GUID
    const lib = koffi.load('pdh.dll');
    const dxgi = koffi.load('dxgi.dll');
    pdh = {
      koffi,
      open: lib.func('long __stdcall PdhOpenQueryW(void *, uintptr_t, _Out_ void **)'),
      add: lib.func('long __stdcall PdhAddEnglishCounterW(void *, const char16_t *, uintptr_t, _Out_ void **)'),
      collect: lib.func('long __stdcall PdhCollectQueryData(void *)'),
      array: lib.func('long __stdcall PdhGetFormattedCounterArrayW(void *, uint32_t, _Inout_ uint32_t *, _Out_ uint32_t *, void *)'),
      factory: dxgi.func('long __stdcall CreateDXGIFactory1(LS_GUID *, _Out_ void **)'),
    };
    return pdh;
  }

  const check = (hr, where) => { if (hr !== 0) throw new Error(`PDH 0x${(hr >>> 0).toString(16)} at ${where}`); };

  // The adapters, from DXGI: { luid (PDH's spelling), dedicated (bytes), software }
  function adapters() {
    const p = api();
    const c = load();
    const f = [null];
    if (p.factory(guid('770AAE78-F26F-4DBA-A829-253C83D1B387'), f) < 0 || !f[0]) return [];
    const out = [];
    try {
      for (let i = 0; i < MAX_ADAPTERS; i++) {
        const a = [null];
        try { c.call(f[0], 12, 'long (uint32_t, _Out_ void **)', i, a); } catch { break; } // EnumAdapters1: DXGI_ERROR_NOT_FOUND ends the list
        try {
          const d = Buffer.alloc(DESC1);
          c.call(a[0], 10, 'long (void *)', d); // GetDesc1
          const hex = (n) => n.toString(16).padStart(8, '0');
          out.push({
            luid: `0x${hex(d.readUInt32LE(300))}_0x${hex(d.readUInt32LE(296))}`,
            dedicated: Number(d.readBigUInt64LE(272)),
            software: (d.readUInt32LE(304) & DXGI_ADAPTER_FLAG_SOFTWARE) !== 0,
          });
        } finally { c.release(a[0]); }
      }
    } finally { c.release(f[0]); }
    return out;
  }

  function items() {
    const p = api();
    const size = [0];
    const count = [0];
    const flags = PDH_FMT_DOUBLE | PDH_FMT_NOCAP100;
    let hr = p.array(counter, flags, size, count, null);
    if ((hr >>> 0) !== PDH_MORE_DATA) { check(hr, 'size'); return []; }
    const buf = Buffer.alloc(size[0]);
    check(p.array(counter, flags, size, count, buf), 'array');
    const out = [];
    for (let i = 0; i < count[0]; i++) {
      const name = p.koffi.decode(p.koffi.decode(buf, i * ITEM, 'void *'), 'char16_t', -1);
      out.push({ name, status: buf.readUInt32LE(i * ITEM + 8), value: buf.readDoubleLE(i * ITEM + 16) });
    }
    return out;
  }

  return {
    name: 'pdh',
    // The first collect: a rate needs two, so the next read has a value
    sample() {
      const p = api();
      if (luid === undefined) luid = pickAdapter(adapters());
      if (luid === null) return;
      if (!query) {
        const q = [null];
        check(p.open(null, 0, q), 'open');
        const cnt = [null];
        check(p.add(q[0], COUNTER, 0, cnt), 'add');
        query = q[0];
        counter = cnt[0];
      }
      check(p.collect(query), 'collect');
      sampled = true;
    },
    // 0–100, or null while there's no value (no adapter, or the first collect)
    read() {
      if (!sampled) { this.sample(); return null; }
      if (luid === null) return null;
      check(api().collect(query), 'collect');
      return adapterUse(items(), luid);
    },
    // A new watch picks the adapter again and starts from a fresh collect
    reset() { sampled = false; luid = undefined; },
  };
}

module.exports = { createWindowsGpu, adapterUse, pickAdapter };
