// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { generateMetadata } from '@/app/anchors/[id]/page';

describe('anchor page metadata', () => {
  it('leaves the image to the segment opengraph-image and keeps the canonical', async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ id: 'cowrie' }) });

    expect(metadata.openGraph?.images).toBeUndefined();
    expect(metadata.alternates?.canonical).toBe('/anchors/cowrie');
  });
});
