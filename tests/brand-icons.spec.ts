// @vitest-environment node
//
// The raster icons in public/ are renders of the brand SVGs on the dark brand
// background #0b1020:
// - public/favicon.svg (the anchor alone) for the 16 and 32 px favicons and
//   app/favicon.ico;
// - public/brand/mark.svg (the anchor with the chain S) for the 180, 192 and
//   512 px icons.
// They used to be placeholder blue circles, then a three-squares mark, so these
// tests sample the pixels that tell the real mark apart. Regenerate with
// `npm run emit-icons`.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');

type Rgba = [number, number, number, number];

const BACKGROUND: Rgba = [0x0b, 0x10, 0x20, 255];
const INK: Rgba = [0xee, 0xf1, 0xff, 255];

// The SVG viewBox is "-14 -10 540 540"; sample points are in its units.
const VIEW = { x: -14, y: -10, size: 540 };

const ICONS: { file: string; size: number; chain: boolean; fullBleed?: boolean }[] = [
  { file: 'public/favicons/favicon-16x16.png', size: 16, chain: false },
  { file: 'public/favicons/favicon-32x32.png', size: 32, chain: false },
  { file: 'public/favicons/apple-touch-icon.png', size: 180, chain: true, fullBleed: true },
  { file: 'public/favicons/icon-192x192.png', size: 192, chain: true },
  { file: 'public/favicons/icon-512x512.png', size: 512, chain: true },
  { file: 'public/icon-192.png', size: 192, chain: true },
  { file: 'public/icon-512.png', size: 512, chain: true },
];

async function pixels(input: string | Buffer) {
  const source = typeof input === 'string' ? resolve(root, input) : input;
  const { data, info } = await sharp(source)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const read = (px: number, py: number): Rgba => {
    const i = (py * info.width + px) * 4;
    return [0, 1, 2, 3].map((c) => data[i + c] ?? 0) as Rgba;
  };
  const at = (u: number, v: number): Rgba => {
    const px = Math.min(info.width - 1, Math.floor(((u - VIEW.x) / VIEW.size) * info.width));
    const py = Math.min(info.height - 1, Math.floor(((v - VIEW.y) / VIEW.size) * info.height));
    return read(px, py);
  };
  // Share of pixels that are clearly the green chain (#3ad29f family).
  const greenShare = () => {
    let green = 0;
    for (let py = 0; py < info.height; py++)
      for (let px = 0; px < info.width; px++) {
        const [r, g, b, a] = read(px, py);
        if (a > 200 && g > 150 && g - r > 70 && g - b > 20) green++;
      }
    return green / (info.width * info.height);
  };
  return { info, at, greenShare };
}

function expectClose(actual: Rgba, expected: Rgba, tolerance: number) {
  const off = actual.map((v, i) => Math.abs(v - (expected[i] ?? 0)));
  expect(
    Math.max(...off),
    `got rgba(${actual.join(',')}), want rgba(${expected.join(',')})`
  ).toBeLessThanOrEqual(tolerance);
}

describe('brand raster icons', () => {
  for (const { file, size, chain, fullBleed } of ICONS) {
    describe(file, () => {
      it(`is ${size}x${size}`, async () => {
        const { info } = await pixels(file);
        expect([info.width, info.height]).toEqual([size, size]);
      });

      it('has the dark brand background beside the mark', async () => {
        const { at } = await pixels(file);
        expectClose(at(40, 250), BACKGROUND, 6);
        expectClose(at(472, 250), BACKGROUND, 6);
      });

      it('draws the anchor stem in the light ink', async () => {
        const { at } = await pixels(file);
        expectClose(at(256, 410), INK, size < 32 ? 60 : 12);
      });

      it('lifts the ring off the stem, like the dot of an i', async () => {
        // At 16 px the ring and its hole blend into a few pixels.
        if (size < 32) return;
        const { at } = await pixels(file);
        // Antialiasing greys the ring's edge at 32 px.
        const tolerance = size < 64 ? 64 : 30;
        expectClose(at(256, 38), INK, tolerance); // the ring itself
        expectClose(at(256, 72), BACKGROUND, tolerance); // the hole in the ring
      });

      it(
        chain ? 'wraps the stem in the green chain S' : 'leaves the chain out at favicon size',
        async () => {
          const { greenShare } = await pixels(file);
          if (chain) expect(greenShare()).toBeGreaterThan(0.02);
          else expect(greenShare()).toBe(0);
        }
      );

      it(fullBleed ? 'is opaque to the corner' : 'has rounded, transparent corners', async () => {
        const { at } = await pixels(file);
        const alpha = at(VIEW.x, VIEW.y)[3];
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

  it('draws the anchor on the dark background at 32 and 48 px', async () => {
    for (const { size, image } of icoEntries('app/favicon.ico')) {
      if (size < 32) continue;
      const { info, at } = await pixels(image);
      expect([info.width, info.height]).toEqual([size, size]);
      expectClose(at(40, 250), BACKGROUND, 6);
      expectClose(at(256, 410), INK, 12);
    }
  });
});
