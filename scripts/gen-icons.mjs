// Gera os ícones PNG do PWA sem depender de bibliotecas externas.
// Uso: node scripts/gen-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/public/icons');
fs.mkdirSync(outDir, { recursive: true });

// ---------- Codificador PNG mínimo ----------
const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([len, typeAndData, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // profundidade de bits
  ihdr[9] = 6; // RGBA
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filtro "none"
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- Desenho do ícone: "</>" sobre um fundo em gradiente ----------
// Coordenadas normalizadas de -0.5 a 0.5.
const SEGMENTS = [
  [-0.2, -0.2, -0.4, 0],
  [-0.4, 0, -0.2, 0.2],
  [0.08, -0.27, -0.08, 0.27],
  [0.2, -0.2, 0.4, 0],
  [0.4, 0, 0.2, 0.2],
];

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function render(size, { rounded, glyphScale }) {
  const rgba = Buffer.alloc(size * size * 4);
  const stroke = 0.055 * glyphScale;
  const radius = 0.22;
  const aa = 1 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size - 0.5;
      const ny = (y + 0.5) / size - 0.5;

      // Máscara do fundo: quadrado com cantos arredondados (ou inteiro, no ícone maskable).
      let bgAlpha = 1;
      if (rounded) {
        const qx = Math.abs(nx) - (0.5 - radius);
        const qy = Math.abs(ny) - (0.5 - radius);
        const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
        bgAlpha = 1 - smoothstep(-aa, aa, outside);
      }

      const t = (nx + ny + 1) / 2; // diagonal do gradiente
      const r = lerp(79, 124, t);
      const g = lerp(140, 92, t);
      const b = lerp(255, 255, t);

      let d = Infinity;
      for (const [x1, y1, x2, y2] of SEGMENTS) {
        d = Math.min(d, distToSegment(nx / glyphScale, ny / glyphScale, x1, y1, x2, y2));
      }
      const glyph = 1 - smoothstep(stroke - aa / glyphScale, stroke + aa / glyphScale, d);

      const i = (y * size + x) * 4;
      rgba[i] = Math.round(lerp(r, 255, glyph));
      rgba[i + 1] = Math.round(lerp(g, 255, glyph));
      rgba[i + 2] = Math.round(lerp(b, 255, glyph));
      rgba[i + 3] = Math.round(bgAlpha * 255);
    }
  }
  return encodePng(size, size, rgba);
}

const targets = [
  { file: 'icon-192.png', size: 192, rounded: true, glyphScale: 1 },
  { file: 'icon-512.png', size: 512, rounded: true, glyphScale: 1 },
  // No ícone maskable o sistema recorta as bordas: fundo inteiro e símbolo menor.
  { file: 'maskable-512.png', size: 512, rounded: false, glyphScale: 0.78 },
];

for (const t of targets) {
  fs.writeFileSync(path.join(outDir, t.file), render(t.size, t));
  console.log(`Ícone gerado: ${t.file}`);
}
