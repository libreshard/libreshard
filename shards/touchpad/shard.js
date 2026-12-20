// The touchpad: fingers on #pad become the PC's mouse (Shard.pointer, permissions.pointer).
// - One finger moves the pointer: the distance times the speed setting, a little more when it moves fast.
// - A quick tap (under TAP_MS, under TAP_PX of movement) clicks; two fingers tapping together right-click.
// - Two fingers moving scroll, by their average movement (SCROLL_PX per wheel notch), the way the
//   "natural" setting says. Once two fingers were down, the gesture stays a scroll until all lift,
//   so the last finger leaving doesn't jump the pointer.
// - The Left and Right buttons hold their mouse button while pressed, so another finger can drag.
// - The strip on the right scrolls by itself ([data-scroll], shard-api.js).
const TAP_MS = 250;
const TAP_PX = 10;
const SCROLL_PX = 25;
const SPEEDS = { slow: 1, normal: 1.6, fast: 2.6 };

let speed = SPEEDS.normal;
let natural = true;
const fingers = new Map(); // pointerId → { x, y, startX, startY }
let gesture = null; // { start, most, moved }: from the first finger down until the last one lifts

const pad = document.getElementById('pad');

function moved(f) { return Math.hypot(f.x - f.startX, f.y - f.startY) > TAP_PX; }

pad.addEventListener('pointerdown', (e) => {
  if (!gesture) gesture = { start: e.timeStamp, most: 0, moved: false };
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY });
  gesture.most = Math.max(gesture.most, fingers.size);
  pad.classList.add('is-touching');
  try { pad.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
});

pad.addEventListener('pointermove', (e) => {
  const f = fingers.get(e.pointerId);
  if (!f) return;
  const dx = e.clientX - f.x;
  const dy = e.clientY - f.y;
  f.x = e.clientX;
  f.y = e.clientY;
  if (moved(f)) gesture.moved = true;
  if (gesture.most === 1) {
    // Faster movement goes further, up to three times
    const boost = 1 + Math.min(2, Math.hypot(dx, dy) / 25);
    Shard.pointer.move(dx * speed * boost, dy * speed * boost);
  } else if (fingers.size >= 2) {
    // Each finger adds its share, so two fingers moving together scroll by their average
    const k = (natural ? -1 : 1) / (fingers.size * SCROLL_PX);
    Shard.pointer.scroll(dx * k, dy * k);
  }
});

function lift(e) {
  if (!fingers.delete(e.pointerId) || fingers.size) return;
  pad.classList.remove('is-touching');
  const g = gesture;
  gesture = null;
  if (!g || g.moved || e.timeStamp - g.start > TAP_MS || e.type === 'pointercancel') return;
  Shard.pointer.click(g.most >= 2 ? 'right' : 'left');
  Shard.vibrate();
}
pad.addEventListener('pointerup', lift);
pad.addEventListener('pointercancel', lift);
pad.addEventListener('contextmenu', (e) => e.preventDefault());

// The mouse buttons: down while pressed, up when the finger lifts or slides off
for (const el of document.querySelectorAll('[data-button]')) {
  let down = false;
  const up = () => { if (down) { down = false; el.classList.remove('is-active'); Shard.pointer.up(el.dataset.button); } };
  el.addEventListener('pointerdown', (e) => {
    down = true;
    el.classList.add('is-active');
    try { el.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    Shard.pointer.down(el.dataset.button);
    Shard.vibrate();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(type, up);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

LS.ready(() => {
  LS.settings((s) => {
    speed = SPEEDS[s.speed] || SPEEDS.normal;
    natural = s.natural !== false;
    // The strip scrolls through shard-api.js: a negative data-scroll turns it the other way
    document.querySelector('[data-scroll]').dataset.scroll = natural ? '30' : '-30';
  });
});
