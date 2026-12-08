// @vitest-environment node
//
// The raster icons in public/ are renders of public/favicon.svg (three stacked
// squares in the #7c5cff -> #3ad29f accent gradient) on the dark brand
// background #0b1020. They used to be placeholder blue circles, so these tests
// sample the pixels that tell the two apart. Regenerate with
// `npm run emit-icons`.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');

type Rgba = [number, number, number, number];

const BACKGROUND: Rgba = [0x0b, 0x10, 0x20, 255];
// The top square is fully opaque and carries its own top-to-bottom gradient,
// so its centre is the midpoint of #7c5cff and #3ad29f.
const ACCENT_MIDPOINT: Rgba = [91, 151, 207, 255];

const ICONS: { file: string; size: number; fullBleed?: boolean }[] = [
  { file: 'public/favicons/favicon-16x16.png', size: 16 },
  { file: 'public/favicons/favicon-32x32.png', size: 32 },
  { file: 'public/favicons/apple-touch-icon.png', size: 180, fullBleed: true },
  { file: 'public/favicons/icon-192x192.png', size: 192 },
  { file: 'public/favicons/icon-512x512.png', size: 512 },
  { file: 'public/icon-192.png', size: 192 },
  { file: 'public/icon-512.png', size: 512 },
];

async function pixels(input: string | Buffer) {
  const source = typeof input === 'string' ? resolve(root, input) : input;
  const { data, info } = await sharp(source)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // x and y are in the SVG's 32-unit viewBox.
  const at = (x: number, y: number): Rgba => {
    const px = Math.min(info.width - 1, Math.floor((x / 32) * info.width));
    const py = Math.min(info.height - 1, Math.floor((y / 32) * info.height));
    const i = (py * info.width + px) * 4;
    return [0, 1, 2, 3].map((c) => data[i + c] ?? 0) as Rgba;
  };
  return { info, at };
}

function expectClose(actual: Rgba, expected: Rgba, tolerance: number) {
  const off = actual.map((v, i) => Math.abs(v - (expected[i] ?? 0)));
  expect(
    Math.max(...off),
    `got rgba(${actual.join(',')}), want rgba(${expected.join(',')})`
  ).toBeLessThanOrEqual(tolerance);
}

describe('brand raster icons', () => {
  for (const { file, size, fullBleed } of ICONS) {
    describe(file, () => {
      it(`is ${size}x${size}`, async () => {
        const { info } = await pixels(file);
        expect([info.width, info.height]).toEqual([size, size]);
      });

      it('has the dark brand background beside the mark', async () => {
        const { at } = await pixels(file);
        expectClose(at(6, 16), BACKGROUND, 6);
        expectClose(at(26, 16), BACKGROUND, 6);
      });

      it('draws the top square of the mark in the accent gradient', async () => {
        const { at } = await pixels(file);
        expectClose(at(16, 6), ACCENT_MIDPOINT, size < 32 ? 40 : 24);
      });

      it('leaves a gap of background between the squares', async () => {
        // The 16px render has a single-pixel gap that antialiasing blends.
        if (size < 32) return;
        const { at } = await pixels(file);
        expectClose(at(16, 11), BACKGROUND, 12);
      });

      it(fullBleed ? 'is opaque to the corner' : 'has rounded, transparent corners', async () => {
        const { at } = await pixels(file);
        const alpha = at(0, 0)[3];
        if (fullBleed) expect(alpha).toBe(255);
        else expect(alpha).toBeLessThan(64);
      });
    });
  }
});

// Next.js serves app/favicon.ico at /favicon.ico. Each entry is stored as PNG
// so it can be decoded and checked like the files above.
function icoEntries(file: string) {
  const ico = readFileSync(resolve(root, file));
  expect(ico.readUInt16LE(2)).toBe(1); // type 1 = icon
  return Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + i * 16;
    const length = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    return { size: ico[entry] || 256, image: ico.subarray(offset, offset + length) };
  });
}

describe('app/favicon.ico', () => {
  it('holds 16, 32 and 48 px images', () => {
    expect(icoEntries('app/favicon.ico').map((e) => e.size)).toEqual([16, 32, 48]);
  });

  it('draws the mark on the dark background at 32 and 48 px', async () => {
    for (const { size, image } of icoEntries('app/favicon.ico')) {
      if (size < 32) continue;
      const { info, at } = await pixels(image);
      expect([info.width, info.height]).toEqual([size, size]);
      expectClose(at(6, 16), BACKGROUND, 6);
      expectClose(at(16, 6), ACCENT_MIDPOINT, 24);
    }
  });
});
