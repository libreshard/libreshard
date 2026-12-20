// What's playing on Windows: the current media session (GlobalSystemMediaTransportControlsSessionManager,
// the one the volume flyout shows), through the WinRT ABI with koffi: no helper process. Checked on
// 2026-12-20 with Spotify and a browser: setting up ~25 ms, a reading ~16 ms, the cover ~34 ms.
// It's read on a timer rather than through the session events, which need callbacks from another
// thread. The cover is only read again when the track changes.
const { scope } = require('./com');
const { COVER_MAX, makeCover, clip } = require('./cover');

const MANAGER = 'Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager';
const IID_MANAGER_STATICS = '2050C4EE-11A0-57DE-AED7-C97C70338245';
const IID_IAsyncInfo = '00000036-0000-0000-C000-000000000046';
const IID_IRandomAccessStream = '905A0FE1-BC53-11DF-8C49-001E4FC686DA';
const IID_IInputStream = '905A0FE2-BC53-11DF-8C49-001E4FC686DA';
const IID_IBufferByteAccess = '905A0FEF-BC53-11DF-8C49-001E4FC686DA';
const BUFFER = 'Windows.Storage.Streams.Buffer';
const IID_IBufferFactory = '71AF914D-C10F-484B-BC50-14BC623B3A27';
// GlobalSystemMediaTransportControlsSessionPlaybackStatus
const STATUS = ['stopped', 'stopped', 'stopped', 'stopped', 'playing', 'paused'];
const ASYNC_TIMEOUT_MS = 2000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Waits for a WinRT async operation and returns its result, which the caller releases (the operation
// itself goes with the scope).
// IAsyncInfo 7: get_Status (0 started, 1 completed). The result is at vtable 8 for IAsyncOperation
// and 10 for IAsyncOperationWithProgress.
async function wait(c, keep, op, resultIndex = 8) {
  keep(op);
  const info = keep(c.queryInterface(op, IID_IAsyncInfo));
  const end = Date.now() + ASYNC_TIMEOUT_MS;
  for (;;) {
    const st = [0];
    c.call(info, 7, 'long (_Out_ int *)', st);
    if (st[0] === 1) break;
    if (st[0] !== 0) throw new Error('WinRT operation failed (status ' + st[0] + ')');
    if (Date.now() > end) throw new Error('WinRT operation timed out');
    await sleep(5);
  }
  return c.getObject(op, resultIndex);
}

// The cover's bytes from an IRandomAccessStreamReference, or null when it's too big
async function readCover(c, keep, ref) {
  const stream = keep(await wait(c, keep, c.getObject(ref, 6))); // OpenReadAsync
  const ras = keep(c.queryInterface(stream, IID_IRandomAccessStream));
  const size = [0n];
  c.call(ras, 6, 'long (_Out_ uint64_t *)', size); // get_Size
  const n = Number(size[0]);
  if (!n || n > COVER_MAX) return null;
  const factory = keep(c.factory(BUFFER, IID_IBufferFactory));
  const buf = [null];
  c.call(factory, 6, 'long (uint32_t, _Out_ void **)', n, buf); // Create(capacity)
  keep(buf[0]);
  const input = keep(c.queryInterface(stream, IID_IInputStream));
  const op = [null];
  c.call(input, 6, 'long (void *, uint32_t, int, _Out_ void **)', buf[0], n, 0, op); // ReadAsync
  const filled = keep(await wait(c, keep, op[0], 10));
  const length = [0];
  c.call(filled, 7, 'long (_Out_ uint32_t *)', length); // IBuffer get_Length
  const access = keep(c.queryInterface(filled, IID_IBufferByteAccess));
  const ptr = [null];
  c.call(access, 3, 'long (_Out_ void **)', ptr); // IBufferByteAccess::Buffer
  return length[0] ? c.bytes(ptr[0], length[0]) : null;
}

function createWindowsMedia() {
  let statics = null;
  let manager = null;
  let track = null; // what the cover belongs to
  let cover = null; // { bytes, type, hash }
  let coverTries = 0;

  return {
    name: 'windows-media-session',
    // { title, artist, album, status: 'playing' | 'paused' | 'stopped', cover: hash | null }, or null
    // when nothing has a media session
    async read() {
      return scope(async (keep, c) => {
        if (!manager) {
          c.init();
          statics = statics || c.factory(MANAGER, IID_MANAGER_STATICS);
          manager = await wait(c, keep, c.getObject(statics, 6)); // RequestAsync; kept for good
        }
        const session = keep(c.getObject(manager, 6)); // GetCurrentSession
        if (!session) { track = null; cover = null; return null; }
        const app = c.getString(session, 6); // SourceAppUserModelId
        const props = keep(await wait(c, keep, c.getObject(session, 7))); // TryGetMediaPropertiesAsync
        const info = keep(c.getObject(session, 9)); // GetPlaybackInfo
        const st = [0];
        c.call(info, 7, 'long (_Out_ int *)', st); // get_PlaybackStatus
        const value = {
          title: clip(c.getString(props, 6)),
          artist: clip(c.getString(props, 9)),
          album: clip(c.getString(props, 10)),
          status: STATUS[st[0]] || 'stopped',
        };
        // A new track: its cover. Players often set the cover a moment after the title, so an empty
        // one is tried again on the next readings.
        const key = [app, value.title, value.artist, value.album].join('\n');
        if (key !== track) { track = key; cover = null; coverTries = 0; }
        if (!cover && coverTries < 3) {
          coverTries++;
          const ref = keep(c.getObject(props, 15)); // get_Thumbnail
          const bytes = ref ? await readCover(c, keep, ref) : null;
          cover = bytes && makeCover(bytes);
        }
        return { ...value, cover: cover ? cover.hash : null };
      });
    },
    cover: () => cover,
  };
}

module.exports = { createWindowsMedia };
