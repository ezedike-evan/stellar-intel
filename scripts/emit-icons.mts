// Renders every raster icon from the real mark in public/favicon.svg.
//
// Usage:
//   npm run emit-icons
//
// The SVG's background follows the colour scheme (white in light mode, black in
// dark). A PNG cannot, so the rasters use the dark brand background #0b1020,
// which reads on both light and dark home screens and tab strips.
//
// The SVG is rendered once at high density and then downscaled to each size,
// which keeps the small favicons crisp. The Apple touch icon is drawn
// full-bleed (square corners) because iOS applies its own rounded mask and
// fills transparent corners with black. app/favicon.ico, which Next.js serves
// at /favicon.ico, holds 16, 32 and 48 px PNG entries.
//
// tests/brand-icons.spec.ts checks the output.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BACKGROUND = '#0b1020';
const MASTER_SIZE = 1024;

const PNGS: { file: string; size: number; fullBleed?: boolean }[] = [
  { file: 'public/favicons/favicon-16x16.png', size: 16 },
  { file: 'public/favicons/favicon-32x32.png', size: 32 },
  { file: 'public/favicons/apple-touch-icon.png', size: 180, fullBleed: true },
  { file: 'public/favicons/icon-192x192.png', size: 192 },
  { file: 'public/favicons/icon-512x512.png', size: 512 },
  { file: 'public/icon-192.png', size: 192 },
  { file: 'public/icon-512.png', size: 512 },
];
const ICO = { file: 'app/favicon.ico', sizes: [16, 32, 48] };

/** public/favicon.svg with its scheme-dependent background pinned to BACKGROUND. */
function brandSvg(fullBleed: boolean): Buffer {
  const source = readFileSync(resolve(repoRoot, 'public/favicon.svg'), 'utf-8');
  let svg = source.replace(
    /<style>[\s\S]*?<\/style>/,
    `<style>.fi-bg { fill: ${BACKGROUND}; }</style>`
  );
  if (svg === source)
    throw new Error('public/favicon.svg has no <style> block to pin the background');
  if (fullBleed) {
    const square = svg.replace('rx="6" class="fi-bg"', 'class="fi-bg"');
    if (square === svg) throw new Error('public/favicon.svg background rect has changed shape');
    svg = square;
  }
  return Buffer.from(svg);
}

/** The SVG viewBox is 32 units; sharp's density is in DPI against a 72 DPI base. */
async function render(fullBleed: boolean, size: number): Promise<Buffer> {
  const master = await sharp(brandSvg(fullBleed), { density: (72 * MASTER_SIZE) / 32 })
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

for (const { file, size, fullBleed = false } of PNGS) {
  writeFileSync(resolve(repoRoot, file), await render(fullBleed, size));
  console.log(`wrote ${file} (${size}x${size})`);
}

const icoImages = await Promise.all(
  ICO.sizes.map(async (size) => ({ size, png: await render(false, size) }))
);
writeFileSync(resolve(repoRoot, ICO.file), ico(icoImages));
console.log(`wrote ${ICO.file} (${ICO.sizes.join(', ')})`);
