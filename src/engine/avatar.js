'use strict';
// Profile-photo comparison. Two accounts using the same picture are very
// likely the same person (or someone who stole it), even when the platforms
// don't publish any link between them, e.g. Facebook and Instagram.
//
// Uses a 256-bit difference hash: it survives resizing and recompression, and
// only recognises the same image. It is not face recognition.

const { request } = require('./http');

const W = 17;
const H = 16;
const MAX_DISTANCE = 28; // of 256 bits

// Image decoding needs Electron (nativeImage). Without a decoder the photo
// comparison is skipped.
let decoder = null;
function setDecoder(fn) {
  decoder = fn;
}

/** Decoder for Electron's main process: Buffer -> W×H BGRA pixels, or null. */
function electronDecoder(nativeImage) {
  return (buf) => {
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return null;
    const px = img.resize({ width: W, height: H, quality: 'good' }).toBitmap();
    return px.length === W * H * 4 ? px : null;
  };
}

/** BGRA pixels -> { hash, generic }. `generic` marks silhouettes and blank images. */
function hashPixels(px) {
  const gray = [];
  const buckets = new Map();
  for (let i = 0; i < W * H; i++) {
    const [b, g, r] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
    gray.push(r * 0.299 + g * 0.587 + b * 0.114);
    const k = `${r >> 5},${g >> 5},${b >> 5}`;
    buckets.set(k, (buckets.get(k) || 0) + 1);
  }
  const hash = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W - 1; x++) hash.push(gray[y * W + x] > gray[y * W + x + 1] + 1 ? 1 : 0);
  // Default avatars are a couple of flat colours; photos have many.
  const dominant = Math.max(...buckets.values()) / (W * H);
  return { hash, generic: buckets.size <= 6 || dominant > 0.6 };
}

function distance(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

const samePhoto = (a, b) => !!a && !!b && !a.generic && !b.generic && distance(a.hash, b.hash) <= MAX_DISTANCE;

/** Download and hash the profile photos, then list matches on each account. */
async function matchAvatars(accounts, { signal, timeout }) {
  if (!decoder) return 0;
  const list = accounts.filter((a) => a.confidence >= 20 && a.profile && /^https:\/\//i.test(a.profile.avatar || '')).slice(0, 40);
  const hashes = new Map();
  await Promise.all(
    list.map(async (a) => {
      const res = await request(a.profile.avatar, { signal, timeout, binary: true, maxBytes: 5_000_000 });
      if (!res.ok || !res.buffer) return;
      try {
        const px = decoder(res.buffer);
        if (px) hashes.set(a.id, hashPixels(px));
      } catch {
        /* not a decodable image */
      }
    })
  );
  let pairs = 0;
  for (const a of list) a.photoMatches = [];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const [a, b] = [list[i], list[j]];
      if (a.site === b.site || !samePhoto(hashes.get(a.id), hashes.get(b.id))) continue;
      a.photoMatches.push(b.id);
      b.photoMatches.push(a.id);
      pairs++;
    }
  return pairs;
}

module.exports = { setDecoder, electronDecoder, matchAvatars, hashPixels, samePhoto, distance, W, H };
