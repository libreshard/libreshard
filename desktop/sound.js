// Plays the library's sounds (see sound-host.js for the messages). Each sound is decoded once and
// kept; tapping one that is playing starts it again; at most MAX_PLAYING sounds at once (the oldest
// stops); "stop-all" (the PC was paused) silences everything. "synth" plays a built-in sound on tap
// (viewer/tap-sounds.js), made on the spot, so it needs no loading.
//
// createPlayer() only needs an AudioContext (and the tap sounds), so test/sounds.test.js runs it with
// fake ones.
const MAX_PLAYING = 4;

function createPlayer(ctx, max = MAX_PLAYING, tapSounds = null) {
  const buffers = new Map(); // id → AudioBuffer
  let playing = []; // [{ id, src }], oldest first

  // An IPC Uint8Array as the ArrayBuffer decodeAudioData takes (it detaches it, so a copy)
  const arrayBuffer = (data) => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

  function stop(entry) {
    try { entry.src.stop(); } catch { /* already ended */ }
    playing = playing.filter((p) => p !== entry);
  }

  async function play(id, volume) {
    const buffer = buffers.get(id);
    if (!buffer) return { ok: false, reason: 'missing' };
    if (ctx.state !== 'running') await ctx.resume();
    for (const p of playing.filter((x) => x.id === id)) stop(p);
    while (playing.length >= max) stop(playing[0]);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = Math.min(1, Math.max(0, Number(volume)));
    src.connect(gain).connect(ctx.destination);
    const entry = { id, src };
    src.onended = () => { playing = playing.filter((p) => p !== entry); };
    playing.push(entry);
    src.start();
    return { ok: true };
  }

  async function outputs(mediaDevices) {
    const list = await mediaDevices.enumerateDevices();
    // "default" and "communications" are aliases of real devices: the PC window offers "Default"
    return list.filter((d) => d.kind === 'audiooutput' && d.deviceId && !['default', 'communications'].includes(d.deviceId))
      .map((d) => ({ id: d.deviceId, label: d.label }));
  }

  // One message from the main process; resolves the answer, or null when it needs none
  async function handle(m, mediaDevices) {
    switch (m.type) {
      case 'decode': {
        const b = await ctx.decodeAudioData(arrayBuffer(m.data));
        return { ok: true, duration: b.duration };
      }
      case 'load':
        buffers.set(m.id, await ctx.decodeAudioData(arrayBuffer(m.data)));
        return { ok: true };
      case 'play': return play(m.id, m.volume);
      case 'synth': {
        if (!tapSounds) return { ok: false };
        if (ctx.state !== 'running') await ctx.resume();
        return { ok: tapSounds.play(ctx, m.name, { volume: m.volume, variant: m.variant }) };
      }
      case 'forget':
        for (const p of playing.filter((x) => x.id === m.id)) stop(p);
        buffers.delete(m.id);
        return null;
      case 'stop-all':
        for (const p of [...playing]) stop(p);
        return null;
      case 'sink':
        try { await ctx.setSinkId(m.sinkId || ''); return { ok: true }; } catch {
          // The output is gone (unplugged): the default one plays instead
          await ctx.setSinkId('').catch(() => {});
          return { ok: false };
        }
      case 'outputs': return { ok: true, outputs: await outputs(mediaDevices) };
      default: return null;
    }
  }

  return { handle, playing: () => playing.map((p) => p.id) };
}

if (typeof window !== 'undefined' && window.soundHost) {
  const player = createPlayer(new AudioContext(), MAX_PLAYING, window.LS_TAP_SOUNDS || null);
  window.soundHost.onMessage(async (m) => {
    let r;
    try { r = await player.handle(m, navigator.mediaDevices); } catch { r = { ok: false }; }
    if (r && m.req) window.soundHost.reply({ ...r, req: m.req });
  });
}
if (typeof module !== 'undefined') module.exports = { createPlayer, MAX_PLAYING };
