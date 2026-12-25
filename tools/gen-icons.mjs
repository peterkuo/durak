import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

function chunk(type, data) {
  const input = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([u32(data.length), input, u32(crc32(input))]);
}

function roundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function rot(px, py, cx, cy, deg) {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const x = px - cx, y = py - cy;
  return [cx + x * c - y * s, cy + x * s + y * c];
}

// Geometric spade SDF for the trump card emblem
function inSpade(px, py, cx, cy, s) {
  const x = (px - cx) / s;
  const y = (py - cy) / s;
  // Upper inverted heart / pointed peak
  const ax = Math.abs(x);
  const lobe = Math.hypot(ax - 0.19, y - 0.04) < 0.22;
  const tri = y < 0.06 && y > -0.46 && ax < (y + 0.46) * 0.78;
  const stem = ax < 0.08 + Math.max(0, y - 0.12) * 0.42 && y >= 0.08 && y < 0.42;
  return lobe || tri || stem;
}

// Geometric crossed shield bar (representing Attack vs Defense!)
function inCrossedBar(px, py, cx, cy, s) {
  const x = (px - cx) / s;
  const y = (py - cy) / s;
  const d1 = Math.abs(x * 0.707 - y * 0.707) < 0.08 && Math.hypot(x, y) < 0.42;
  const d2 = Math.abs(x * 0.707 + y * 0.707) < 0.08 && Math.hypot(x, y) < 0.42;
  return d1 || d2;
}

function renderPNG(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const bg = [0x34, 0x57, 0x47];       // Deep pine felt
  const bgDark = [0x1f, 0x36, 0x2c];
  const ivory = [0xfb, 0xf9, 0xf4];
  const border = [0xc9, 0xc0, 0xae];
  const gold = [0xda, 0xa8, 0x4a];
  const crimson = [0xb8, 0x32, 0x27];
  const ink = [0x22, 0x20, 0x1d];

  const ss = 2;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const rad = Math.hypot(u - 0.5, v - 0.5);
          const t = Math.min(1, rad / 0.72);
          let col = [
            bg[0] + (bgDark[0] - bg[0]) * t * 0.65,
            bg[1] + (bgDark[1] - bg[1]) * t * 0.65,
            bg[2] + (bgDark[2] - bg[2]) * t * 0.65
          ];

          // Subtle gold frame ring
          const ring = Math.abs(rad - 0.435);
          if (ring < 0.014) col = gold;

          // Horizontal face-up trump card peeking out below the draw stack (iconic Durak motif!)
          const dTrump = roundedRect(u, v, 0.54, 0.56, 0.27, 0.17, 0.036);
          if (dTrump < 0) {
            col = dTrump > -0.013 ? gold : ivory;
            if (inSpade(u, v, 0.68, 0.56, 0.21)) col = crimson;
          }

          // Top vertical defending card tilted slightly
          const [fx, fy] = rot(u, v, 0.43, 0.44, -8);
          const dShadow = roundedRect(fx - 0.015, fy - 0.02, 0.43, 0.44, 0.20, 0.27, 0.038);
          if (dShadow < 0 && roundedRect(fx, fy, 0.43, 0.44, 0.20, 0.27, 0.038) >= 0) {
            col = [col[0] * 0.55, col[1] * 0.55, col[2] * 0.55];
          }
          const dFront = roundedRect(fx, fy, 0.43, 0.44, 0.20, 0.27, 0.038);
          if (dFront < 0) {
            col = dFront > -0.013 ? border : ivory;
            if (fy > 0.20 && fy < 0.235 && fx > 0.265 && fx < 0.595) col = gold;
            if (inSpade(fx, fy, 0.43, 0.45, 0.24)) col = ink;
            if (inCrossedBar(fx, fy, 0.43, 0.46, 0.10)) col = crimson;
          }

          rAcc += col[0]; gAcc += col[1]; bAcc += col[2];
        }
      }
      const off = y * (size * 3 + 1) + 1 + x * 3;
      raw[off] = Math.round(rAcc / (ss * ss));
      raw[off + 1] = Math.round(gAcc / (ss * ss));
      raw[off + 2] = Math.round(bAcc / (ss * ss));
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(size), u32(size), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

mkdirSync('icons', { recursive: true });
for (const n of [180, 192, 512]) {
  writeFileSync(`icons/app-${n}.png`, renderPNG(n));
}
console.log('Generated durak icons: 180, 192, 512');
