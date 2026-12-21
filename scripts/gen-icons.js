/**
 * Generates the PWA PNG icons (a red cricket ball with a stitched seam) with no image
 * libraries: rasterize with 4x4 supersampling, encode PNG with zlib.
 *   node scripts/gen-icons.js
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (buf) => {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const BG = [11, 16, 22];
const BALL = [215, 38, 61];
const SEAM = [255, 255, 255];

function render(size, { ballScale = 0.78, rounded = true }) {
  const S = 4;
  const c = size / 2;
  const R = (size / 2) * ballScale;
  const corner = size * 0.22;
  const inBg = (x, y) => {
    if (!rounded) return true;
    const dx = Math.max(corner - x, 0, x - (size - corner));
    const dy = Math.max(corner - y, 0, y - (size - corner));
    return dx * dx + dy * dy <= corner * corner;
  };
  const sample = (x, y) => {
    if (!inBg(x, y)) return null;
    const dx = x - c;
    const dy = y - c;
    if (dx * dx + dy * dy > R * R) return BG;
    // Two seam arcs: circles centred outside the ball on the left and right.
    for (const side of [-1, 1]) {
      const cx = c + side * R * 1.25;
      const rr = R * 0.82;
      const d = Math.hypot(x - cx, y - c);
      if (Math.abs(d - rr) < R * 0.045) {
        const ang = Math.atan2(y - c, x - cx);
        if (Math.floor((ang * rr) / (R * 0.12)) % 2 === 0) return SEAM; // stitches
      }
    }
    // soft highlight
    const h = Math.max(0, 1 - Math.hypot(x - (c - R * 0.35), y - (c - R * 0.4)) / (R * 0.7));
    return BALL.map((v) => Math.min(255, Math.round(v + h * 40)));
  };
  return png(size, (px, py) => {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < S; sy++) {
      for (let sx = 0; sx < S; sx++) {
        const col = sample(px + (sx + 0.5) / S, py + (sy + 0.5) / S);
        if (col) {
          r += col[0];
          g += col[1];
          b += col[2];
          a += 255;
        }
      }
    }
    const n = S * S;
    return a ? [Math.round(r / (a / 255)), Math.round(g / (a / 255)), Math.round(b / (a / 255)), Math.round(a / n)] : [0, 0, 0, 0];
  });
}

const out = path.resolve('web/public/icons');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'icon-192.png'), render(192, { ballScale: 0.78 }));
fs.writeFileSync(path.join(out, 'icon-512.png'), render(512, { ballScale: 0.78 }));
fs.writeFileSync(path.join(out, 'maskable-512.png'), render(512, { ballScale: 0.6, rounded: false }));
console.log('icons written to', out);
