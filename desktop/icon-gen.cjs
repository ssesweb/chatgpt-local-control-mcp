"use strict";

const zlib = require("node:zlib");

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function blendPixel(buf, idx, r, g, b, alpha) {
  const a = clamp01(alpha);
  if (a <= 0) return;
  const dstA = buf[idx + 3] / 255;
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * a + buf[idx] * dstA * (1 - a)) / outA);
  buf[idx + 1] = Math.round((g * a + buf[idx + 1] * dstA * (1 - a)) / outA);
  buf[idx + 2] = Math.round((b * a + buf[idx + 2] * dstA * (1 - a)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, radius) {
  const dx = Math.abs(px - cx) - (halfW - radius);
  const dy = Math.abs(py - cy) - (halfH - radius);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - radius;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 0 ? clamp01((wx * vx + wy * vy) / lenSq) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

const STATUS_COLORS = {
  healthy: [16, 185, 129],
  partial: [245, 158, 11],
  error: [239, 68, 68],
  stopped: [148, 163, 184],
};

function createAppIconPng(size = 64, status = null) {
  const rgba = Buffer.alloc(size * size * 4, 0);
  const center = (size - 1) / 2;
  const half = size * 0.42;
  const radius = size * 0.22;
  const stroke = Math.max(1.5, size * 0.078);

  for (let y = 0; y < size; y += 1) {
    const t = y / Math.max(1, size - 1);
    const bgR = Math.round(36 + (24 - 36) * t);
    const bgG = Math.round(36 + (24 - 36) * t);
    const bgB = Math.round(40 + (27 - 40) * t);

    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      const dBox = sdRoundedBox(x, y, center, center, half, half, radius);
      const boxAlpha = clamp01(0.5 - dBox);
      if (boxAlpha > 0) {
        blendPixel(rgba, idx, bgR, bgG, bgB, boxAlpha);
      }

      const dTop = sdSegment(
        x,
        y,
        size * 0.3,
        size * 0.36,
        size * 0.46,
        size * 0.5
      );
      const dBot = sdSegment(
        x,
        y,
        size * 0.46,
        size * 0.5,
        size * 0.3,
        size * 0.64
      );
      const dBar = sdSegment(
        x,
        y,
        size * 0.53,
        size * 0.63,
        size * 0.7,
        size * 0.63
      );
      const glyphDist = Math.min(dTop, dBot, dBar) - stroke * 0.5;
      const glyphAlpha = clamp01(0.65 - glyphDist) * boxAlpha;
      if (glyphAlpha > 0) {
        blendPixel(rgba, idx, 255, 255, 255, glyphAlpha);
      }
    }
  }

  if (status && STATUS_COLORS[status]) {
    const [sr, sg, sb] = STATUS_COLORS[status];
    const dotCx = size * 0.76;
    const dotCy = size * 0.76;
    const dotR = Math.max(2.6, size * 0.2);
    const ringR = dotR + Math.max(1.1, size * 0.055);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const idx = (y * size + x) * 4;
        const dist = Math.hypot(x - dotCx, y - dotCy);
        const ringAlpha = clamp01(0.6 - (dist - ringR));
        if (ringAlpha > 0) {
          blendPixel(rgba, idx, 15, 23, 42, ringAlpha);
        }
        const dotAlpha = clamp01(0.6 - (dist - dotR));
        if (dotAlpha > 0) {
          blendPixel(rgba, idx, sr, sg, sb, dotAlpha);
        }
      }
    }
  }

  return encodePngRgba(size, size, rgba);
}

function createMacTrayIconPng(size = 36, status = null) {
  const rgba = Buffer.alloc(size * size * 4, 0);
  const center = (size - 1) / 2;
  const halfW = size * 0.42;
  const halfH = size * 0.36;
  const radius = size * 0.14;
  const frameStroke = Math.max(1.8, size * 0.068);
  const glyphStroke = Math.max(2.0, size * 0.075);

  const hasDot = status === "healthy" || status === "partial" || status === "error";
  const dotCx = size * 0.84;
  const dotCy = size * 0.2;
  const dotR = size * 0.115;
  const dotCutR = dotR + size * 0.075;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      const dBox = sdRoundedBox(x, y, center, center + size * 0.03, halfW, halfH, radius);
      const frameDist = Math.abs(dBox) - frameStroke * 0.5;
      let alpha = clamp01(0.65 - frameDist);

      const dTop = sdSegment(x, y, size * 0.27, size * 0.39, size * 0.43, size * 0.52);
      const dBot = sdSegment(x, y, size * 0.43, size * 0.52, size * 0.27, size * 0.65);
      const dBar = sdSegment(x, y, size * 0.52, size * 0.64, size * 0.71, size * 0.64);
      const glyphDist = Math.min(dTop, dBot, dBar) - glyphStroke * 0.5;
      const glyphAlpha = clamp01(0.65 - glyphDist);
      alpha = Math.max(alpha, glyphAlpha);

      if (hasDot) {
        const dDot = Math.hypot(x - dotCx, y - dotCy);
        if (dDot < dotCutR) {
          alpha = 0;
        }
        const dotAlpha = clamp01(0.65 - (dDot - dotR));
        alpha = Math.max(alpha, dotAlpha);
      }

      if (alpha > 0) {
        blendPixel(rgba, idx, 0, 0, 0, alpha);
      }
    }
  }

  return encodePngRgba(size, size, rgba);
}

module.exports = {
  createAppIconPng,
  createMacTrayIconPng,
};
