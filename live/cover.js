// What's playing, as both systems give it: its texts cut to a sensible length, and its cover as live
// data keeps it: the image bytes, their type and a short hash. Tablets get only the hash in 'state'
// messages and load the image over HTTP (/live/<session>/<shard>/cover).
const crypto = require('crypto');

const COVER_MAX = 2 * 1024 * 1024;
const TEXT_MAX = 200; // title, artist and album are cut to this length
const clip = (v) => String(v || '').slice(0, TEXT_MAX);

// The image type from its first bytes, or null for anything else
function imageType(b) {
  if (b.length > 8 && b[0] === 0x89 && b.subarray(1, 4).toString() === 'PNG') return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 6 && b.subarray(0, 4).toString() === 'GIF8') return 'image/gif';
  if (b.length > 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

// { bytes, type, hash }, or null when the bytes aren't an image of a known type or are too big
function makeCover(bytes) {
  if (!bytes || !bytes.length || bytes.length > COVER_MAX) return null;
  const type = imageType(bytes);
  return type ? { bytes, type, hash: crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 16) } : null;
}

module.exports = { COVER_MAX, imageType, makeCover, clip };
