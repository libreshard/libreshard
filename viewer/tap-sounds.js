// The built-in sounds on tap: a short tone made with Web Audio, no files. The same code plays them
// on the tablet (viewer/app.js, "on the tablet") and in the PC's hidden sound window (desktop/sound.js,
// "on the PC"), so they sound alike in both places.
//
// play(ctx, name, { volume, variant }) with name one of NAMES and variant 'tap' (default), 'long' (a
// long press: lower and longer) or 'double' (a double tap: two quick, higher ones). Returns false for
// an unknown name. In a page it's window.LS_TAP_SOUNDS; in Node, module.exports (for the tests).
(function (root) {
  const NAMES = ['tap', 'click', 'soft'];
  // Each one a tone that falls from one frequency to another: wave, Hz, length in ms, attack in s,
  // and how loud at full volume (a square wave sounds much louder than a sine)
  const VOICES = {
    tap: { type: 'sine', from: 1200, to: 600, ms: 70, attack: 0.002, level: 0.8 },
    click: { type: 'square', from: 2400, to: 1800, ms: 18, attack: 0.001, level: 0.3 },
    soft: { type: 'triangle', from: 660, to: 520, ms: 140, attack: 0.012, level: 0.8 },
  };
  const SILENT = 0.0001; // exponential ramps can't reach 0

  function tone(ctx, v, at, level, pitch, stretch) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const end = at + (v.ms * stretch) / 1000;
    osc.type = v.type;
    osc.frequency.setValueAtTime(v.from * pitch, at);
    osc.frequency.exponentialRampToValueAtTime(v.to * pitch, end);
    gain.gain.setValueAtTime(SILENT, at);
    gain.gain.exponentialRampToValueAtTime(level, at + v.attack);
    gain.gain.exponentialRampToValueAtTime(SILENT, end);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(end + 0.02);
  }

  function play(ctx, name, { volume = 1, variant } = {}) {
    const v = Object.prototype.hasOwnProperty.call(VOICES, name) ? VOICES[name] : null;
    if (!v) return false;
    const level = Math.min(1, Math.max(0, Number(volume) || 0)) * v.level;
    if (level <= SILENT) return true;
    const at = ctx.currentTime + 0.005;
    if (variant === 'long') tone(ctx, v, at, level, 0.7, 1.8);
    else if (variant === 'double') { tone(ctx, v, at, level, 1.15, 0.8); tone(ctx, v, at + 0.09, level, 1.15, 0.8); }
    else tone(ctx, v, at, level, 1, 1);
    return true;
  }

  const api = { NAMES, play };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LS_TAP_SOUNDS = api;
})(typeof window !== 'undefined' ? window : globalThis);
