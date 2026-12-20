// The master volume on Windows: IAudioEndpointVolume of the default output, through COM with koffi.
// Checked on 2026-12-20: getting the endpoint takes a few ms and a reading ~64 µs, so it's read on a
// timer instead of registering for change notices (that needs a COM object with callbacks from
// another thread). The default output is looked up on every reading, so switching to headphones
// is followed at once.
const { scope, guid, ComError } = require('./com');

const CLSID_MMDeviceEnumerator = 'BCDE0395-E52F-467C-8E3D-C4579291692E';
const IID_IMMDeviceEnumerator = 'A95664D2-9614-4F35-A746-DE8DB63617E6';
const IID_IAudioEndpointVolume = '5CDF2C82-841E-4546-9722-0CF74078229A';
const E_NOTFOUND = 0x80070490; // no output device at all

function createWindowsVolume() {
  let enumerator = null;
  return {
    name: 'windows-core-audio',
    // { level: 0–100, muted }, or null when the PC has no output device
    async read() {
      return scope(async (keep, c) => {
        if (!enumerator) {
          c.init();
          enumerator = c.create(CLSID_MMDeviceEnumerator, IID_IMMDeviceEnumerator);
        }
        // IMMDeviceEnumerator 4: GetDefaultAudioEndpoint(eRender, eMultimedia, IMMDevice **)
        const dev = [null];
        try { c.call(enumerator, 4, 'long (int, int, _Out_ void **)', 0, 1, dev); } catch (e) {
          if (e instanceof ComError && e.hr === E_NOTFOUND) return null;
          throw e;
        }
        keep(dev[0]);
        // IMMDevice 3: Activate(REFIID, CLSCTX_INPROC_SERVER, NULL, void **)
        const vol = [null];
        c.call(dev[0], 3, 'long (LS_GUID *, uint32_t, void *, _Out_ void **)', guid(IID_IAudioEndpointVolume), 1, null, vol);
        keep(vol[0]);
        // IAudioEndpointVolume 9: GetMasterVolumeLevelScalar(float *), 15: GetMute(BOOL *)
        const level = [0];
        const muted = [0];
        c.call(vol[0], 9, 'long (_Out_ float *)', level);
        c.call(vol[0], 15, 'long (_Out_ int *)', muted);
        return { level: Math.round(level[0] * 100), muted: !!muted[0] };
      });
    },
  };
}

module.exports = { createWindowsVolume };
