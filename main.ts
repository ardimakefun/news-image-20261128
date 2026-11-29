// THE WORLD TODAY — one image summing up Saturday 28 November 2026.
// A self-contained newspaper front page drawn from scratch in pure
// TypeScript: palette raster canvas, hand-built 5x7 bitmap font, and a
// from-scratch PNG writer (CRC32, Adler-32, fixed-Huffman DEFLATE).
// No dependencies, no network, no randomness: the same bytes every run.
//
// Output: $MAKEFUN_OUTPUT_DIR/entry.png, or /output/entry.png.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Checksums
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(buf: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// ---------------------------------------------------------------------------
// DEFLATE (RFC 1951) with fixed Huffman codes + LZ77 matching.
// ---------------------------------------------------------------------------

// Length codes 257..285: [base length, extra bits]
const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67,
  83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5,
  5, 5, 0,
];

// Distance codes 0..29: [base distance, extra bits]
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769,
  1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11,
  11, 12, 12, 13, 13,
];

function lenCode(len: number): number {
  for (let i = LEN_BASE.length - 1; i >= 0; i--) {
    if (len >= LEN_BASE[i]) return 257 + i;
  }
  return 257;
}

function distCode(dist: number): number {
  for (let i = DIST_BASE.length - 1; i >= 0; i--) {
    if (dist >= DIST_BASE[i]) return i;
  }
  return 0;
}

// Fixed-Huffman literal/length code for a symbol 0..287.
// Returns [code, bitLength]; bits are emitted MSB-first per RFC 1951.
function litCode(sym: number): [number, number] {
  if (sym < 144) return [0x30 + sym, 8];
  if (sym < 256) return [0x190 + (sym - 144), 9];
  if (sym < 280) return [sym - 256, 7];
  return [0xc0 + (sym - 280), 8];
}

class BitWriter {
  bytes: number[] = [];
  private acc = 0;
  private nbits = 0;

  // Write the low `count` bits of `value`, LSB first.
  writeBits(value: number, count: number): void {
    this.acc |= (value & ((1 << count) - 1)) << this.nbits;
    this.nbits += count;
    while (this.nbits >= 8) {
      this.bytes.push(this.acc & 0xff);
      this.acc >>>= 8;
      this.nbits -= 8;
    }
  }

  // Write a Huffman code whose bits are defined MSB-first.
  writeCode(code: number, count: number): void {
    let reversed = 0;
    for (let i = 0; i < count; i++) {
      reversed = (reversed << 1) | ((code >> i) & 1);
    }
    this.writeBits(reversed, count);
  }

  finish(): Uint8Array {
    if (this.nbits > 0) this.bytes.push(this.acc & 0xff);
    this.acc = 0;
    this.nbits = 0;
    return Uint8Array.from(this.bytes);
  }
}

function deflateFixed(raw: Uint8Array): Uint8Array {
  const w = new BitWriter();
  // BFINAL=1, BTYPE=01 (fixed Huffman).
  w.writeBits(1, 1);
  w.writeBits(1, 2);

  // Hash of 3-byte sequences -> last few positions (newest first).
  const table = new Map<number, number[]>();
  const hashAt = (p: number): number =>
    ((raw[p] << 16) ^ (raw[p + 1] << 8) ^ raw[p + 2]) >>> 0;

  let i = 0;
  const n = raw.length;
  while (i < n) {
    let bestLen = 0;
    let bestDist = 0;
    if (i + 2 < n) {
      const h = hashAt(i);
      const cands = table.get(h);
      if (cands) {
        for (const cand of cands) {
          const dist = i - cand;
          if (dist > 32768) break;
          let len = 0;
          while (
            len < 258 &&
            i + len < n &&
            raw[cand + len] === raw[i + len]
          ) {
            len++;
          }
          if (len > bestLen) {
            bestLen = len;
            bestDist = dist;
            if (len >= 258) break;
          }
        }
      }
      // Record this position (keep newest 4 per hash).
      const list = cands ?? [];
      list.unshift(i);
      if (list.length > 4) list.length = 4;
      table.set(h, list);
    }
    if (bestLen >= 3) {
      const lc = lenCode(bestLen);
      const [code, bits] = litCode(lc);
      w.writeCode(code, bits);
      w.writeBits(bestLen - LEN_BASE[lc - 257], LEN_EXTRA[lc - 257]);
      const dc = distCode(bestDist);
      w.writeCode(dc, 5); // distance codes are Huffman codes: MSB-first
      w.writeBits(bestDist - DIST_BASE[dc], DIST_EXTRA[dc]);
      // Record the positions we skipped over so later matches can use them.
      for (let j = 1; j < bestLen; j++) {
        const p = i + j;
        if (p + 2 < n) {
          const h2 = hashAt(p);
          const l2 = table.get(h2) ?? [];
          l2.unshift(p);
          if (l2.length > 4) l2.length = 4;
          table.set(h2, l2);
        }
      }
      i += bestLen;
    } else {
      const [code, bits] = litCode(raw[i]);
      w.writeCode(code, bits);
      i++;
    }
  }
  // End of block.
  const [ecode, ebits] = litCode(256);
  w.writeCode(ecode, ebits);
  return w.finish();
}

// ---------------------------------------------------------------------------
// PNG writer (indexed colour, 8-bit, one IDAT).
// ---------------------------------------------------------------------------

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcData = new Uint8Array(4 + data.length);
  crcData.set(out.subarray(4, 8), 0);
  crcData.set(data, 4);
  dv.setUint32(8 + data.length, crc32(crcData));
  return out;
}

function encodePng(
  width: number,
  height: number,
  indices: Uint8Array,
  palette: Array<[number, number, number]>,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // colour type: palette
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const plte = new Uint8Array(palette.length * 3);
  palette.forEach(([r, g, b], i) => {
    plte[i * 3] = r;
    plte[i * 3 + 1] = g;
    plte[i * 3 + 2] = b;
  });

  // Scanlines with filter byte 0 (None).
  const raw = new Uint8Array(height * (width + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0;
    raw.set(indices.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }

  const deflated = deflateFixed(raw);
  const zlib = new Uint8Array(2 + deflated.length + 4);
  zlib[0] = 0x78;
  zlib[1] = 0x9c;
  zlib.set(deflated, 2);
  new DataView(zlib.buffer).setUint32(2 + deflated.length, adler32(raw));

  const sig = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const parts = [
    sig,
    chunk("IHDR", ihdr),
    chunk("PLTE", plte),
    chunk("IDAT", zlib),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Palette (indices are the image's only colours)
// ---------------------------------------------------------------------------

const PALETTE: Array<[number, number, number]> = [
  [248, 244, 233], // 0  paper
  [26, 26, 26], // 1  ink
  [179, 39, 30], // 2  red
  [31, 78, 121], // 3  blue
  [22, 50, 79], // 4  dark blue
  [200, 164, 21], // 5  gold
  [46, 125, 50], // 6  green
  [15, 118, 110], // 7  teal
  [217, 119, 6], // 8  orange
  [107, 114, 128], // 9  grey
  [217, 210, 192], // 10 light tan
  [127, 179, 213], // 11 sky
  [123, 75, 42], // 12 brown
  [232, 160, 160], // 13 pink
  [127, 29, 29], // 14 dark red
  [255, 255, 255], // 15 white
  [229, 217, 184], // 16 sand
  [11, 42, 74], // 17 navy
  [107, 33, 168], // 18 purple
  [191, 227, 240], // 19 pale blue
  [58, 58, 58], // 20 dark grey
  [245, 222, 179], // 21 wheat
  [34, 139, 34], // 22 grass green
  [220, 220, 220], // 23 light grey
];

const PAPER = 0;
const INK = 1;
const RED = 2;
const BLUE = 3;
const DBLUE = 4;
const GOLD = 5;
const GREEN = 6;
const TEAL = 7;
const ORANGE = 8;
const GREY = 9;
const TAN = 10;
const SKY = 11;
const BROWN = 12;
const PINK = 13;
const DRED = 14;
const WHITE = 15;
const SAND = 16;
const NAVY = 17;
const PURPLE = 18;
const PBLUE = 19;
const DGREY = 20;
const WHEAT = 21;
const GRASS = 22;
const LGREY = 23;

// ---------------------------------------------------------------------------
// Canvas: an indexed-colour raster with simple drawing primitives.
// ---------------------------------------------------------------------------

const W = 1024;
const H = 1024;

class Canvas {
  px = new Uint8Array(W * H); // defaults to palette 0 (paper)

  set(x: number, y: number, c: number): void {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    this.px[y * W + x] = c;
  }

  get(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= W || y >= H) return PAPER;
    return this.px[y * W + x];
  }

  fillRect(x: number, y: number, w: number, h: number, c: number): void {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(W, x + w);
    const y1 = Math.min(H, y + h);
    for (let yy = y0; yy < y1; yy++) {
      this.px.fill(c, yy * W + x0, yy * W + x1);
    }
  }

  rect(x: number, y: number, w: number, h: number, c: number, t = 1): void {
    this.fillRect(x, y, w, t, c);
    this.fillRect(x, y + h - t, w, t, c);
    this.fillRect(x, y, t, h, c);
    this.fillRect(x + w - t, y, t, h, c);
  }

  // Bresenham line, with optional thickness.
  line(x0: number, y0: number, x1: number, y1: number, c: number, t = 1): void {
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    let x = x0;
    let y = y0;
    const half = Math.floor(t / 2);
    for (;;) {
      this.fillRect(x - half, y - half, t, t, c);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        x += sx;
      }
      if (e2 < dx) {
        err += dx;
        y += sy;
      }
    }
  }

  // Filled circle.
  disc(cx: number, cy: number, r: number, c: number): void {
    for (let y = -r; y <= r; y++) {
      const half = Math.floor(Math.sqrt(r * r - y * y));
      this.fillRect(cx - half, cy + y, half * 2 + 1, 1, c);
    }
  }

  // Circle outline.
  ring(cx: number, cy: number, r: number, c: number, t = 1): void {
    for (let a = 0; a < 360; a += 2) {
      const rad = (a * Math.PI) / 180;
      const x = Math.round(cx + r * Math.cos(rad));
      const y = Math.round(cy + r * Math.sin(rad));
      this.fillRect(x - Math.floor(t / 2), y - Math.floor(t / 2), t, t, c);
    }
  }

  // Filled ellipse.
  ellipse(cx: number, cy: number, rx: number, ry: number, c: number): void {
    for (let y = -ry; y <= ry; y++) {
      const half = Math.floor(
        rx * Math.sqrt(Math.max(0, 1 - (y * y) / (ry * ry))),
      );
      this.fillRect(cx - half, cy + y, half * 2 + 1, 1, c);
    }
  }

  // Filled triangle.
  tri(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    c: number,
  ): void {
    const minY = Math.min(y0, y1, y2);
    const maxY = Math.max(y0, y1, y2);
    for (let y = minY; y <= maxY; y++) {
      const xs: number[] = [];
      const edges: Array<[number, number, number, number]> = [
        [x0, y0, x1, y1],
        [x1, y1, x2, y2],
        [x2, y2, x0, y0],
      ];
      for (const [ax, ay, bx, by] of edges) {
        if ((ay <= y && by > y) || (by <= y && ay > y)) {
          xs.push(Math.round(ax + ((y - ay) * (bx - ax)) / (by - ay)));
        }
      }
      if (xs.length >= 2) {
        const lo = Math.min(...xs);
        const hi = Math.max(...xs);
        this.fillRect(lo, y, hi - lo + 1, 1, c);
      }
    }
  }

  // Filled polygon (scanline, even-odd).
  poly(points: Array<[number, number]>, c: number): void {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, y] of points) {
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    for (let y = minY; y <= maxY; y++) {
      const xs: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i];
        const [bx, by] = points[(i + 1) % points.length];
        if ((ay <= y && by > y) || (by <= y && ay > y)) {
          xs.push(Math.round(ax + ((y - ay) * (bx - ax)) / (by - ay)));
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        this.fillRect(xs[k], y, xs[k + 1] - xs[k] + 1, 1, c);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 5x7 bitmap font, drawn by me. Each glyph is 7 rows of 5 cells.
// ---------------------------------------------------------------------------

type Glyph = string[];

const FONT: Record<string, Glyph> = {
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
  C: [".####", "#....", "#....", "#....", "#....", "#....", ".####"],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  G: [".####", "#....", "#....", "#.###", "#...#", "#...#", ".###."],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  I: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "#####"],
  J: ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  N: ["#...#", "##..#", "##..#", "#.#.#", "#..##", "#..##", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  Q: [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
  X: ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
  Y: ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
  "0": [".###.", "#..##", "#.#.#", "##..#", "#...#", "#...#", ".###."],
  "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  "3": ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
  "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  "6": [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
  "7": ["#####", "....#", "...#.", "...#.", "..#..", "..#..", "..#.."],
  "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
  "9": [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
  a: [".....", ".....", ".###.", "....#", ".####", "#...#", ".####"],
  b: ["#....", "#....", "####.", "#...#", "#...#", "#...#", "####."],
  c: [".....", ".....", ".####", "#....", "#....", "#....", ".####"],
  d: ["....#", "....#", ".####", "#...#", "#...#", "#...#", ".####"],
  e: [".....", ".....", ".###.", "#...#", "#####", "#....", ".###."],
  f: ["..##.", ".#..#", ".#...", "####.", ".#...", ".#...", ".#..."],
  g: [".....", ".....", ".###.", "#...#", "#...#", ".####", "....#"],
  h: ["#....", "#....", "####.", "#...#", "#...#", "#...#", "#...#"],
  i: ["..#..", ".....", ".##..", "..#..", "..#..", "..#..", ".###."],
  j: ["...#.", ".....", "..##.", "...#.", "...#.", "...#.", ".##.."],
  k: ["#....", "#....", "#..#.", "#.#..", "##...", "#.#..", "#..#."],
  l: [".##..", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
  m: [".....", ".....", "##.#.", "#.#.#", "#.#.#", "#.#.#", "#.#.#"],
  n: [".....", ".....", "####.", "#...#", "#...#", "#...#", "#...#"],
  o: [".....", ".....", ".###.", "#...#", "#...#", "#...#", ".###."],
  p: [".....", ".....", "####.", "#...#", "#...#", "####.", "#...."],
  q: [".....", ".....", ".####", "#...#", "#...#", ".####", "....#"],
  r: [".....", ".....", "#.##.", "##..#", "#....", "#....", "#...."],
  s: [".....", ".....", ".####", "#....", ".###.", "....#", "####."],
  t: [".#...", ".#...", "####.", ".#...", ".#...", ".#...", "..##."],
  u: [".....", ".....", "#...#", "#...#", "#...#", "#...#", ".###."],
  v: [".....", ".....", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  w: [".....", ".....", "#...#", "#...#", "#.#.#", "#.#.#", ".#.#."],
  x: [".....", ".....", "#...#", ".#.#.", "..#..", ".#.#.", "#...#"],
  y: [".....", ".....", "#...#", "#...#", "#...#", ".####", "....#"],
  z: [".....", ".....", "#####", "...#.", "..#..", ".#...", "#####"],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
  ".": [".....", ".....", ".....", ".....", ".....", ".....", ".##.."],
  ",": [".....", ".....", ".....", ".....", ".....", ".##..", ".#..."],
  "!": ["..#..", "..#..", "..#..", "..#..", "..#..", ".....", "..#.."],
  "?": [".###.", "#...#", "....#", "...#.", "..#..", ".....", "..#.."],
  ":": [".....", ".##..", ".##..", ".....", ".##..", ".##..", "....."],
  ";": [".....", ".##..", ".##..", ".....", ".##..", ".##..", ".#..."],
  "-": [".....", ".....", ".....", ".###.", ".....", ".....", "....."],
  "—": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
  "(": ["...#.", "..#..", ".#...", ".#...", ".#...", "..#..", "...#."],
  ")": [".#...", "..#..", "...#.", "...#.", "...#.", "..#..", ".#..."],
  "/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
  "%": ["#...#", "#..#.", "...#.", "..#..", ".#...", "#..#.", "#...#"],
  $: ["..#..", ".####", "#.#..", ".###.", "..#.#", "####.", "..#.."],
  "&": [".##..", "#..#.", "#..#.", ".#...", "#.#.#", "#..#.", ".##.#"],
  "@": [".###.", "#...#", "#.###", "#.#.#", "#.###", "#....", ".###."],
  "+": [".....", "..#..", "..#..", "#####", "..#..", "..#..", "....."],
  "=": [".....", ".....", "#####", ".....", "#####", ".....", "....."],
  "*": [".....", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "....."],
  "#": [".#.#.", ".#.#.", "#####", ".#.#.", "#####", ".#.#.", ".#.#."],
  '"': [".#.#.", ".#.#.", ".#.#.", ".....", ".....", ".....", "....."],
  "'": ["..#..", "..#..", ".#...", ".....", ".....", ".....", "....."],
  "[": [".###.", ".#...", ".#...", ".#...", ".#...", ".#...", ".###."],
  "]": [".###.", "...#.", "...#.", "...#.", "...#.", "...#.", ".###."],
  _: [".....", ".....", ".....", ".....", ".....", ".....", "#####"],
  "<": ["...#.", "..#..", ".#...", "#....", ".#...", "..#..", "...#."],
  ">": [".#...", "..#..", "...#.", "....#", "...#.", "..#..", ".#..."],
};

const CHAR_W = 6; // 5 glyph cells + 1 gap, in font units
const CHAR_H = 7;

function textWidth(s: string, scale: number): number {
  return s.length * CHAR_W * scale - scale;
}

function drawChar(
  cv: Canvas,
  ch: string,
  x: number,
  y: number,
  scale: number,
  color: number,
): void {
  const g = FONT[ch] ?? FONT["?"];
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 5; c++) {
      if (g[r][c] === "#") {
        cv.fillRect(x + c * scale, y + r * scale, scale, scale, color);
      }
    }
  }
}

function drawText(
  cv: Canvas,
  s: string,
  x: number,
  y: number,
  scale: number,
  color: number,
): void {
  for (let i = 0; i < s.length; i++) {
    drawChar(cv, s[i], x + i * CHAR_W * scale, y, scale, color);
  }
}

function drawTextCentered(
  cv: Canvas,
  s: string,
  cx: number,
  y: number,
  scale: number,
  color: number,
): void {
  drawText(cv, s, cx - Math.floor(textWidth(s, scale) / 2), y, scale, color);
}

// Greedy word wrap: returns lines that fit `maxWidth` px at `scale`.
function wrapText(s: string, maxWidth: number, scale: number): string[] {
  const maxChars = Math.max(1, Math.floor((maxWidth + scale) / (CHAR_W * scale)));
  const words = s.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    if (cur === "") {
      cur = word;
    } else if (cur.length + 1 + word.length <= maxChars) {
      cur += " " + word;
    } else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur !== "") lines.push(cur);
  return lines;
}

// Draw wrapped text, return the y just below the last line.
function drawWrapped(
  cv: Canvas,
  s: string,
  x: number,
  y: number,
  maxWidth: number,
  scale: number,
  color: number,
  lineGap = 3,
): number {
  const lines = wrapText(s, maxWidth, scale);
  for (let i = 0; i < lines.length; i++) {
    drawText(cv, lines[i], x, y + i * (CHAR_H * scale + lineGap), scale, color);
  }
  return y + lines.length * (CHAR_H * scale + lineGap);
}

// ---------------------------------------------------------------------------
// Illustrations. Each draws inside a box (x, y, w, h) on a background colour.
// ---------------------------------------------------------------------------

function skyBox(cv: Canvas, x: number, y: number, w: number, h: number, bg: number): void {
  cv.fillRect(x, y, w, h, bg);
  cv.rect(x, y, w, h, INK, 1);
}

// 1. Los Angeles earthquake — big lead illustration: seismograph trace over
// cracked ground and a skyline.
function drawQuake(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, PBLUE);
  // Skyline.
  const base = y + h - 52;
  const bw = Math.floor(w / 7);
  for (let i = 0; i < 7; i++) {
    const bh = 26 + ((i * 37) % 34);
    const bx = x + 6 + i * bw;
    cv.fillRect(bx, base - bh, bw - 5, bh, DGREY);
    // Windows.
    for (let wy = base - bh + 5; wy < base - 6; wy += 9) {
      for (let wx = bx + 3; wx < bx + bw - 8; wx += 8) {
        cv.fillRect(wx, wy, 3, 4, GOLD);
      }
    }
  }
  // Ground.
  cv.fillRect(x, base, w, h - (base - y), SAND);
  // Crack zigzag.
  cv.line(x + 20, base + 4, x + 60, base + 22, INK, 3);
  cv.line(x + 60, base + 22, x + 96, base + 10, INK, 3);
  cv.line(x + 96, base + 10, x + 150, base + 30, INK, 3);
  cv.line(x + 150, base + 30, x + 210, base + 14, INK, 3);
  cv.line(x + 210, base + 14, x + w - 30, base + 34, INK, 3);
  // Seismograph strip across the top.
  cv.fillRect(x + 8, y + 8, w - 16, 34, WHITE);
  cv.rect(x + 8, y + 8, w - 16, 34, INK, 1);
  const mid = y + 25;
  let px = x + 12;
  let py = mid;
  const spikes = [0, 2, -3, 5, -9, 14, -16, 9, -4, 2, 0, -2, 3, -6, 11, -13, 7, -3, 1, 0];
  for (const s of spikes) {
    const nx = px + Math.floor((w - 24) / spikes.length);
    const ny = mid + s;
    cv.line(px, py, nx, ny, RED, 2);
    px = nx;
    py = ny;
  }
  // Magnitude badge.
  cv.fillRect(x + w - 92, y + 52, 84, 30, DRED);
  cv.rect(x + w - 92, y + 52, 84, 30, WHITE, 1);
  drawText(cv, "M5.0", x + w - 84, y + 58, 2, WHITE);
}

// 2. Kunar school blast — explosion starburst over a schoolhouse.
function drawBlast(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, WHEAT);
  const cx = x + Math.floor(w / 2);
  const cy = y + Math.floor(h / 2) - 4;
  // Starburst rays.
  for (let k = 0; k < 10; k++) {
    const a = (k * Math.PI) / 5;
    const r1 = 8;
    const r2 = k % 2 === 0 ? 24 : 17;
    cv.line(
      Math.round(cx + r1 * Math.cos(a)),
      Math.round(cy + r1 * Math.sin(a)),
      Math.round(cx + r2 * Math.cos(a)),
      Math.round(cy + r2 * Math.sin(a)),
      ORANGE,
      3,
    );
  }
  cv.disc(cx, cy, 9, RED);
  cv.disc(cx, cy, 5, GOLD);
  // Schoolhouse below.
  const sy = y + h - 16;
  cv.fillRect(x + 8, sy - 10, w - 16, 10, BROWN);
  cv.tri(x + 6, sy - 10, x + Math.floor(w / 2), sy - 20, x + w - 6, sy - 10, DRED);
  cv.fillRect(x + Math.floor(w / 2) - 4, sy - 8, 8, 8, INK);
}

// 3. MSF Gaza clinic — medical cross on a clinic building.
function drawClinic(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, PBLUE);
  const bx = x + 8;
  const by = y + 14;
  const bw = w - 16;
  const bh = h - 22;
  cv.fillRect(bx, by, bw, bh, WHITE);
  cv.rect(bx, by, bw, bh, INK, 1);
  // Roof.
  cv.fillRect(bx - 2, by - 6, bw + 4, 6, DRED);
  // Cross emblem.
  const cx = bx + Math.floor(bw / 2);
  const cy = by + Math.floor(bh / 2);
  cv.fillRect(cx - 4, cy - 12, 8, 24, RED);
  cv.fillRect(cx - 12, cy - 4, 24, 8, RED);
  // Windows.
  cv.fillRect(bx + 4, by + 4, 6, 6, SKY);
  cv.fillRect(bx + bw - 10, by + 4, 6, 6, SKY);
  cv.fillRect(bx + 4, by + bh - 10, 6, 6, SKY);
  cv.fillRect(bx + bw - 10, by + bh - 10, 6, 6, SKY);
}

// 4. Drone night — quadcopter over dark sky with a blast below.
function drawDrone(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, NAVY);
  // Stars.
  const stars: Array<[number, number]> = [[8, 6], [20, 12], [w - 10, 8], [w - 22, 16], [12, 22], [w - 8, 26]];
  for (const [sx, sy] of stars) cv.fillRect(x + sx, y + sy, 2, 2, WHITE);
  const cx = x + Math.floor(w / 2);
  const cy = y + 20;
  // Arms.
  cv.line(cx - 14, cy - 6, cx + 14, cy + 6, WHITE, 2);
  cv.line(cx - 14, cy + 6, cx + 14, cy - 6, WHITE, 2);
  // Rotors.
  cv.fillRect(cx - 20, cy - 9, 12, 3, LGREY);
  cv.fillRect(cx + 8, cy - 9, 12, 3, LGREY);
  cv.fillRect(cx - 20, cy + 6, 12, 3, LGREY);
  cv.fillRect(cx + 8, cy + 6, 12, 3, LGREY);
  // Body.
  cv.fillRect(cx - 7, cy - 5, 14, 10, DGREY);
  cv.rect(cx - 7, cy - 5, 14, 10, WHITE, 1);
  cv.disc(cx, cy, 2, RED);
  // Blast on the ground.
  const gy = y + h - 10;
  cv.fillRect(x + 6, gy, w - 12, 4, ORANGE);
  cv.disc(cx, gy - 2, 7, ORANGE);
  cv.disc(cx, gy - 2, 4, GOLD);
}

// 5. Netanyahu / Eisenkot — two podiums, two figures.
function drawPodiums(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, SAND);
  // Blue stripes (flag hint).
  cv.fillRect(x, y + 4, w, 3, BLUE);
  cv.fillRect(x, y + h - 4, w, 3, BLUE);
  const cy = y + h - 22;
  // Figure A.
  cv.disc(x + 16, cy - 16, 6, NAVY);
  cv.fillRect(x + 10, cy - 10, 12, 10, NAVY);
  cv.fillRect(x + 8, cy, 16, 22, DBLUE);
  // Figure B.
  cv.disc(x + w - 16, cy - 16, 6, DGREY);
  cv.fillRect(x + w - 22, cy - 10, 12, 10, DGREY);
  cv.fillRect(x + w - 24, cy, 16, 22, DGREY);
  // Handshake in the middle.
  cv.line(x + 24, cy - 6, x + Math.floor(w / 2), cy + 2, INK, 2);
  cv.line(x + w - 24, cy - 6, x + Math.floor(w / 2), cy + 2, INK, 2);
  cv.disc(x + Math.floor(w / 2), cy + 2, 3, RED);
}

// 6. Palestine vote — ballot box with a ballot slip.
function drawBallot(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, PBLUE);
  const bx = x + 10;
  const by = y + h - 26;
  const bw = w - 20;
  cv.fillRect(bx, by, bw, 20, BLUE);
  cv.rect(bx, by, bw, 20, INK, 1);
  cv.fillRect(bx - 3, by - 5, bw + 6, 5, DBLUE);
  // Slot.
  cv.fillRect(bx + Math.floor(bw / 2) - 8, by - 5, 16, 2, INK);
  // Ballot slip going in.
  cv.fillRect(bx + Math.floor(bw / 2) - 7, by - 22, 14, 18, WHITE);
  cv.rect(bx + Math.floor(bw / 2) - 7, by - 22, 14, 18, INK, 1);
  // Check mark.
  cv.line(bx + Math.floor(bw / 2) - 4, by - 13, bx + Math.floor(bw / 2) - 1, by - 10, GREEN, 2);
  cv.line(bx + Math.floor(bw / 2) - 1, by - 10, bx + Math.floor(bw / 2) + 5, by - 18, GREEN, 2);
}

// 7. Canary migrants — small boat on waves.
function drawBoat(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, PBLUE);
  cv.disc(x + w - 12, y + 10, 7, GOLD);
  const wy = y + h - 22;
  // Hull.
  cv.poly(
    [
      [x + 8, wy - 8],
      [x + w - 8, wy - 8],
      [x + w - 14, wy + 4],
      [x + 14, wy + 4],
    ],
    BROWN,
  );
  // People.
  for (const px of [16, 26, 36]) {
    cv.disc(x + px, wy - 12, 3, INK);
    cv.fillRect(x + px - 3, wy - 9, 6, 4, DRED);
  }
  // Waves.
  for (let i = 0; i < 3; i++) {
    const yy = wy + 8 + i * 5;
    for (let wx = x + 4; wx < x + w - 8; wx += 12) {
      cv.line(wx, yy, wx + 4, yy - 3, BLUE, 2);
      cv.line(wx + 4, yy - 3, wx + 8, yy, BLUE, 2);
    }
  }
}

// 8. France protest — crowd heads and placards.
function drawProtest(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, WHEAT);
  // Placards.
  cv.fillRect(x + 6, y + 6, 16, 11, WHITE);
  cv.rect(x + 6, y + 6, 16, 11, INK, 1);
  cv.line(x + 14, y + 17, x + 14, y + 30, INK, 2);
  cv.fillRect(x + w - 24, y + 8, 16, 11, RED);
  cv.rect(x + w - 24, y + 8, 16, 11, INK, 1);
  cv.line(x + w - 16, y + 19, x + w - 16, y + 32, INK, 2);
  // Crowd.
  const gy = y + h - 8;
  const heads = [10, 20, 30, 40, 50];
  const cols = [NAVY, DRED, DGREY, TEAL, BROWN];
  for (let i = 0; i < 5; i++) {
    const hx = x + heads[i] + (i % 2) * 2;
    const hy = gy - 12 - (i % 2) * 4;
    cv.disc(hx, hy, 5, cols[i]);
    cv.fillRect(hx - 6, hy + 5, 12, gy - hy - 5, cols[i]);
  }
}

// 9. Taiwan vote — bar chart: DPP 10, KMT 11 of 22 seats.
function drawBars(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, WHITE);
  const base = y + h - 10;
  const maxH = h - 24;
  // KMT bar (11) with its value inside the bar.
  const kmtH = Math.floor((maxH * 11) / 11);
  cv.fillRect(x + 8, base - kmtH, 12, kmtH, BLUE);
  drawText(cv, "11", x + 9, base - kmtH + 3, 1, WHITE);
  // DPP bar (10) with its value inside the bar.
  const dppH = Math.floor((maxH * 10) / 11);
  cv.fillRect(x + 26, base - dppH, 12, dppH, GREEN);
  drawText(cv, "10", x + 27, base - dppH + 3, 1, WHITE);
  // Other bar (1).
  const othH = Math.floor((maxH * 1) / 11);
  cv.fillRect(x + 44, base - othH, 8, othH, GREY);
  cv.line(x + 4, base, x + w - 4, base, INK, 1);
}

// 10. Black Friday — shopping cart with a price tag.
function drawCart(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, PINK);
  // Basket.
  cv.poly(
    [
      [x + 10, y + 14],
      [x + w - 8, y + 14],
      [x + w - 14, y + h - 16],
      [x + 16, y + h - 16],
    ],
    WHITE,
  );
  cv.rect(x + 10, y + 14, w - 18, h - 30, INK, 1);
  // Handle.
  cv.line(x + 6, y + 10, x + 12, y + 14, INK, 2);
  // Wheels.
  cv.disc(x + 18, y + h - 10, 3, INK);
  cv.disc(x + w - 18, y + h - 10, 3, INK);
  // Goods: a box and a ball.
  cv.fillRect(x + 16, y + 6, 10, 8, GOLD);
  cv.disc(x + w - 20, y + 8, 5, RED);
  // Price tag.
  cv.fillRect(x + w - 26, y + h - 26, 22, 12, DRED);
  drawText(cv, "$", x + w - 24, y + h - 25, 1, WHITE);
}

// 11. World Liberty token — falling chart with a coin.
function drawCrash(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, WHITE);
  // Axes.
  cv.line(x + 8, y + 6, x + 8, y + h - 8, INK, 1);
  cv.line(x + 8, y + h - 8, x + w - 6, y + h - 8, INK, 1);
  // Falling line.
  const pts: Array<[number, number]> = [
    [10, 12],
    [18, 16],
    [26, 14],
    [34, 26],
    [42, 38],
    [50, 44],
  ];
  for (let i = 0; i + 1 < pts.length; i++) {
    cv.line(x + pts[i][0], y + pts[i][1], x + pts[i + 1][0], y + pts[i + 1][1], RED, 2);
  }
  // Down arrow head.
  cv.tri(x + 46, y + 36, x + 54, y + 36, x + 50, y + 46, RED);
  // Coin.
  cv.disc(x + w - 14, y + 12, 8, GOLD);
  cv.ring(x + w - 14, y + 12, 8, BROWN, 1);
  drawText(cv, "W", x + w - 18, y + 8, 1, BROWN);
  drawText(cv, "-50%", x + 8, y + h - 18, 1, DRED);
}

// 12. Brentford 4-0 — football and scoreboard.
function drawFootball(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, GRASS);
  // Pitch lines.
  cv.line(x + 4, y + Math.floor(h / 2), x + w - 4, y + Math.floor(h / 2), WHITE, 1);
  cv.ellipse(x + Math.floor(w / 2), y + Math.floor(h / 2), 12, 5, WHITE);
  // Scoreboard.
  cv.fillRect(x + 6, y + 5, w - 12, 14, INK);
  drawText(cv, "BRE 4-0 MUN", x + 8, y + 8, 1, WHITE);
  // Ball.
  const bx = x + Math.floor(w / 2);
  const by = y + h - 16;
  cv.disc(bx, by, 10, WHITE);
  cv.ring(bx, by, 10, INK, 1);
  cv.disc(bx, by, 3, INK);
  cv.line(bx - 7, by - 6, bx - 3, by - 2, INK, 1);
  cv.line(bx + 7, by - 6, bx + 3, by - 2, INK, 1);
  cv.line(bx, by + 7, bx, by + 3, INK, 1);
}

// 13. Mike Love — guitar and music notes.
function drawGuitar(cv: Canvas, x: number, y: number, w: number, h: number): void {
  skyBox(cv, x, y, w, h, SAND);
  // Sun / beach circle.
  cv.disc(x + w - 14, y + 12, 9, GOLD);
  // Guitar body.
  cv.ellipse(x + 20, y + h - 18, 13, 10, BROWN);
  cv.disc(x + 20, y + h - 18, 4, INK);
  // Neck.
  cv.line(x + 26, y + h - 24, x + w - 8, y + 12, BROWN, 4);
  // Strings.
  cv.line(x + 24, y + h - 22, x + w - 10, y + 14, INK, 1);
  // Music notes.
  drawNote(cv, x + w - 26, y + h - 30, INK);
  drawNote(cv, x + 8, y + 8, RED);
}

function drawNote(cv: Canvas, x: number, y: number, c: number): void {
  // Quaver: stem + head + flag.
  cv.fillRect(x, y, 2, 12, c);
  cv.ellipse(x - 2, y + 12, 4, 3, c);
  cv.line(x + 2, y, x + 7, y + 4, c, 2);
}

// ---------------------------------------------------------------------------
// The 13 stories of Saturday 28 November 2026 (from the research file).
// Headlines are capped at 3 lines and summaries at 4 lines in their cards.
// ---------------------------------------------------------------------------

type DrawFn = (cv: Canvas, x: number, y: number, w: number, h: number) => void;

interface Story {
  tag: string;
  headline: string;
  summary: string;
  draw: DrawFn;
}

const LEAD: Story = {
  tag: "LEAD STORY - UNITED STATES",
  headline: "LOS ANGELES SHAKEN BY M5.0 EARTHQUAKE",
  summary:
    "A magnitude 5.0 quake struck off Manhattan Beach at 9:30 a.m., the biggest in the area since 2014. More than 40 aftershocks followed; no major damage reported.",
  draw: drawQuake,
};

const STORIES: Story[] = [
  {
    tag: "AFGHANISTAN",
    headline: "BLAST NEAR AFGHAN SCHOOL KILLS 10",
    summary:
      "A mining depot blast by a school in Kunar killed 10, mostly children, and injured 110.",
    draw: drawBlast,
  },
  {
    tag: "GAZA",
    headline: "ISRAELI STRIKE HITS MSF CLINIC IN GAZA",
    summary:
      "Two guards died when a drone hit an MSF clinic in Gaza City. MSF deaths there now total 17.",
    draw: drawClinic,
  },
  {
    tag: "UKRAINE",
    headline: "RECORD DRONE NIGHT OVER UKRAINE",
    summary:
      "A strike on Nizhyn killed 7. Drone totals are claims: Kyiv 162, Moscow 1,246.",
    draw: drawDrone,
  },
  {
    tag: "ISRAEL",
    headline: "NETANYAHU OFFERS EISENKOT FIRST TURN AS PM",
    summary:
      "Netanyahu said he would let Gadi Eisenkot lead first in a rotating unity government.",
    draw: drawPodiums,
  },
  {
    tag: "PALESTINE",
    headline: "EIGHT NATIONS PRESS PALESTINIANS TO VOTE IN 2027",
    summary:
      "Eight nations urged the Palestinian Authority to hold elections in early 2027.",
    draw: drawBallot,
  },
  {
    tag: "SPAIN",
    headline: "14 MIGRANTS FOUND DEAD OFF CANARY ISLANDS",
    summary:
      "Fourteen migrants died on a boat adrift near the Canary Islands. Survivors were rescued.",
    draw: drawBoat,
  },
  {
    tag: "FRANCE",
    headline: "FRENCH PROTESTS DRAW SMALL CROWDS",
    summary:
      "Protests in France drew 44,500 people, 12,500 in Paris, far fewer than a week ago.",
    draw: drawProtest,
  },
  {
    tag: "TAIWAN",
    headline: "KMT HOLDS TAIPEI AS DPP GAINS IN TAIWAN VOTE",
    summary:
      "Chiang Wan-an won a second term as Taipei mayor with 53.7%. The DPP took 10 of 22 seats.",
    draw: drawBars,
  },
  {
    tag: "UNITED STATES",
    headline: "BLACK FRIDAY ONLINE SALES HIT RECORD $13.1B",
    summary:
      "US online Black Friday spending rose 11% to a record $13.1 billion, Adobe Analytics said.",
    draw: drawCart,
  },
  {
    tag: "CRYPTO",
    headline: "TRUMP-BACKED CRYPTO TOKEN SLIDES ABOUT 50%",
    summary:
      "The Trump family-backed World Liberty token lost about half its value overnight.",
    draw: drawCrash,
  },
  {
    tag: "FOOTBALL",
    headline: "BRENTFORD THRASH MAN UTD 4-0",
    summary:
      "Callum Wilson scored twice as Brentford beat Manchester United 4-0 in Pochettino's home debut.",
    draw: drawFootball,
  },
  {
    tag: "OBITUARY",
    headline: "BEACH BOYS FOUNDER MIKE LOVE DIES AT 85",
    summary:
      "Mike Love, Beach Boys co-founder and singer of 'Surfin' USA', died on Saturday aged 85.",
    draw: drawGuitar,
  },
];

// ---------------------------------------------------------------------------
// Layout: a newspaper front page, 1024 x 1024.
// ---------------------------------------------------------------------------

const MARGIN = 24;
const CONTENT_W = W - 2 * MARGIN; // 976

function drawMasthead(cv: Canvas): void {
  // Double rule above the nameplate.
  cv.fillRect(MARGIN, 18, CONTENT_W, 2, INK);
  cv.fillRect(MARGIN, 23, CONTENT_W, 1, INK);
  drawTextCentered(cv, "THE WORLD TODAY", Math.floor(W / 2), 34, 6, INK);
  drawTextCentered(cv, "Saturday, 28 November 2026", Math.floor(W / 2), 88, 3, DRED);
  drawTextCentered(
    cv,
    "WORLD NEWS IN ONE PAGE - 13 STORIES",
    Math.floor(W / 2),
    116,
    2,
    DGREY,
  );
  // Double rule below.
  cv.fillRect(MARGIN, 136, CONTENT_W, 2, INK);
  cv.fillRect(MARGIN, 140, CONTENT_W, 1, INK);
}

function drawLead(cv: Canvas): void {
  const x = MARGIN;
  const y = 150;
  const h = 182;
  cv.rect(x, y, CONTENT_W, h, INK, 2);
  LEAD.draw(cv, x + 2, y + 2, 356, h - 4);
  const tx = x + 372;
  const tw = CONTENT_W - 372 - 14;
  drawText(cv, LEAD.tag, tx, y + 12, 1, RED);
  drawWrapped(cv, LEAD.headline, tx, y + 30, tw, 3, INK, 4);
  drawWrapped(cv, LEAD.summary, tx, y + 92, tw, 2, DGREY, 4);
  // Dateline strip under the lead.
  drawText(
    cv,
    "LOS ANGELES - The strongest shaking in the city in 12 years.",
    tx,
    y + 168,
    1,
    INK,
  );
}

function drawCard(cv: Canvas, s: Story, cx: number, cy: number): void {
  const cw = 317;
  drawText(cv, s.tag, cx + 8, cy + 6, 1, RED);
  s.draw(cv, cx + 8, cy + 18, 56, 56);
  drawWrapped(cv, s.headline, cx + 72, cy + 18, cw - 72 - 8, 2, INK, 3);
  drawWrapped(cv, s.summary, cx + 8, cy + 82, cw - 16, 2, DGREY, 3);
}

function drawGrid(cv: Canvas): void {
  const top = 344;
  const rowH = 152;
  const colX = [MARGIN, 353, 682];
  const colW = 317;
  for (let i = 0; i < STORIES.length; i++) {
    const row = Math.floor(i / 3);
    const col = i % 3;
    drawCard(cv, STORIES[i], colX[col], top + row * rowH);
  }
  // Column and row rules.
  for (const vx of [341, 670]) {
    cv.fillRect(vx, top, 1, 4 * rowH, TAN);
  }
  for (let r = 1; r < 4; r++) {
    cv.fillRect(MARGIN, top + r * rowH, CONTENT_W, 1, TAN);
  }
  void colW;
}

function drawFooter(cv: Canvas): void {
  cv.fillRect(MARGIN, 960, CONTENT_W, 2, INK);
  drawTextCentered(
    cv,
    "Sources: AP, Reuters, CNN, MSF, USGS, Adobe Analytics",
    Math.floor(W / 2),
    972,
    2,
    DGREY,
  );
  drawTextCentered(
    cv,
    "All 13 stories were reported on Saturday, 28 November 2026.",
    Math.floor(W / 2),
    994,
    1,
    DGREY,
  );
}

function buildImage(): Uint8Array {
  const cv = new Canvas();
  cv.fillRect(0, 0, W, H, PAPER);
  drawMasthead(cv);
  drawLead(cv);
  drawGrid(cv);
  drawFooter(cv);
  return encodePng(W, H, cv.px, PALETTE);
}

function main(): void {
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  mkdirSync(outDir, { recursive: true });
  const png = buildImage();
  writeFileSync(join(outDir, "entry.png"), png);
}

main();
