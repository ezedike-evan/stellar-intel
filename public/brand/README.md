# Brand assets

Canonical Stellar Intel brand assets. All source files live here; derived
raster assets (PNG at the exact sizes GitHub, X, and OpenGraph expect) are
regenerated from these sources.

## Inventory

| File | Size | Purpose |
|------|------|---------|
| `social-preview.svg` | 1280 × 640 | GitHub **Settings → Social preview** image. Source of truth. |
| `social-preview.png` | 1280 × 640 | PNG export uploaded to GitHub. Regenerate after every SVG edit. |
| `og.png` _(planned)_ | 1200 × 630 | OpenGraph card for blog posts and link previews. |
| `x-card.png` _(planned)_ | 1200 × 1200 | Square X / Twitter card variant. |
| `wordmark-light.svg` _(planned)_ | — | Wordmark on light backgrounds. |
| `wordmark-dark.svg` _(planned)_ | — | Wordmark on dark backgrounds. |
| `mark.svg` | 540 × 540 viewBox | The mark: an anchor whose lifted ring makes an **i** (Intel), wrapped by a chain **S** (Stellar) that passes behind, in front of, then behind the stem. Dark background. Source for the 180/192/512 px icons. |
| `mark-light.svg` | 540 × 540 viewBox | The mark on the light paper background. |
| `public/favicon.svg` | 540 × 540 viewBox | The anchor alone, for favicon sizes: the chain S turns to noise below about 48 px. Source for the 16/32/48 px icons. |
| `public/favicons/*.png`, `public/icon-*.png`, `app/favicon.ico` | 16/32/48/180/192/512 | Raster icons rendered from the two SVGs above. Regenerate with `npm run emit-icons`. |

## Regenerating the GitHub social preview

```bash
# Option A: rsvg-convert (preferred — exact DPI, sharp gradients).
rsvg-convert -o public/brand/social-preview.png \
  -w 1280 -h 640 public/brand/social-preview.svg

# Option B: inkscape (fallback; matches above).
inkscape public/brand/social-preview.svg \
  --export-type=png --export-width=1280 --export-height=640 \
  --export-filename=public/brand/social-preview.png
```

Then upload via GitHub → **Settings → Social preview → Upload an image**.

## Regenerating the raster icons

```bash
npm run emit-icons
```

`scripts/emit-icons.mts` renders each source at high density with `sharp`, then
downscales it. `public/favicon.svg` (the anchor alone) makes the 16 and 32 px
favicons and `app/favicon.ico` (16, 32 and 48 px); `public/brand/mark.svg` (with
the chain S) makes the Apple touch icon, `icon-192x192.png`, `icon-512x512.png`,
`public/icon-192.png` and `public/icon-512.png`. Both sit on the dark background
`#0b1020`; the Apple touch icon is square because iOS rounds it itself.
`tests/brand-icons.spec.ts` checks the output, so rerun the script after any
change to either SVG.

## Mark colours

- Background: `#0b1020`
- Anchor (ink): `#eef1ff` on dark, `#0b1020` on light
- Chain (signal green): `#3ad29f` on dark, `#119a6c` on light

## Design tokens

- Background: linear gradient `#0b1020 → #17204a`
- Accent: linear gradient `#7c5cff → #3ad29f`
- Body text: `#cfd6ff`
- Muted text: `#aab1d9`
- Chip outline: `#33407a` on `#1a2350`

Keep these consistent across every brand asset. When introducing a new
asset, reuse the tokens above rather than sampling colours by eye.
