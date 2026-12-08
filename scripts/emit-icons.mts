// Renders every raster icon from the brand SVGs.
//
// Usage:
//   npm run emit-icons
//
// Two sources, because one drawing does not work at every size:
// - public/favicon.svg, the anchor alone, for 16, 32 and 48 px (the favicon
//   PNGs and app/favicon.ico). The chain S turns to noise below about 48 px.
// - public/brand/mark.svg, the full mark with the chain S, for the 180, 192 and
//   512 px home-screen icons.
//
// Both are drawn on the dark brand background #0b1020 in a rounded square.
// Each source is rendered once at high density and then downscaled, which
// keeps the small sizes crisp. The Apple touch icon is drawn full-bleed
// (square corners) because iOS applies its own rounded mask and fills
// transparent corners with black. app/favicon.ico holds 16, 32 and 48 px PNG
// entries.
//
// tests/brand-icons.spec.ts checks the output.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MASTER_SIZE = 1024;
const VIEWBOX = 540;
const CORNER = 'rx="110"';

type Source = 'public/favicon.svg' | 'public/brand/mark.svg';
const SMALL: Source = 'public/favicon.svg';
const FULL: Source = 'public/brand/mark.svg';

const PNGS: { file: string; size: number; source: Source; fullBleed?: boolean }[] = [
  { file: 'public/favicons/favicon-16x16.png', size: 16, source: SMALL },
  { file: 'public/favicons/favicon-32x32.png', size: 32, source: SMALL },
  { file: 'public/favicons/apple-touch-icon.png', size: 180, source: FULL, fullBleed: true },
  { file: 'public/favicons/icon-192x192.png', size: 192, source: FULL },
  { file: 'public/favicons/icon-512x512.png', size: 512, source: FULL },
  { file: 'public/icon-192.png', size: 192, source: FULL },
  { file: 'public/icon-512.png', size: 512, source: FULL },
];
const ICO = { file: 'app/favicon.ico', sizes: [16, 32, 48] };

/** A brand SVG, optionally with its rounded background squared off. */
function brandSvg(source: Source, fullBleed: boolean): Buffer {
  const svg = readFileSync(resolve(repoRoot, source), 'utf-8');
  if (!fullBleed) return Buffer.from(svg);
  const square = svg.replace(CORNER, 'rx="0"');
  if (square === svg) throw new Error(`${source} background rect no longer has ${CORNER}`);
  return Buffer.from(square);
}

/** sharp's density is in DPI against a 72 DPI base; the viewBox is 540 units. */
async function render(source: Source, fullBleed: boolean, size: number): Promise<Buffer> {
  const master = await sharp(brandSvg(source, fullBleed), { density: (72 * MASTER_SIZE) / VIEWBOX })
    .resize(MASTER_SIZE, MASTER_SIZE)
    .png()
    .toBuffer();
  return sharp(master)
    .resize(size, size, { kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** An ICO container whose entries are PNG images (supported by every current browser). */
function ico(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

for (const { file, size, source, fullBleed = false } of PNGS) {
  writeFileSync(resolve(repoRoot, file), await render(source, fullBleed, size));
  console.log(`wrote ${file} (${size}x${size})`);
}

const icoImages = await Promise.all(
  ICO.sizes.map(async (size) => ({ size, png: await render(SMALL, false, size) }))
);
writeFileSync(resolve(repoRoot, ICO.file), ico(icoImages));
console.log(`wrote ${ICO.file} (${ICO.sizes.join(', ')})`);
