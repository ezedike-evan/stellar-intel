/**
 * @vitest-environment node
 *
 * Testnet anchors must stay out of everything that enumerates mainnet anchors.
 */
import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { ANCHORS, ANCHOR_HOME_DOMAINS, registryStats } from '@/constants/anchors';
import { TESTNET_ANCHORS } from '@/constants/testnet-anchors';
import { getAnchorById, getTrackedAnchors } from '@/lib/stellar/anchors';
import { isAllowedAnchorHost } from '@/lib/api/anchor-allowlist';
import { generateStaticParams } from '@/app/anchors/[id]/page';
import sitemap from '@/app/sitemap';
import { GET as census } from '@/app/api/v1/anchors/census/route';
import { buildCensus } from '../scripts/anchor-survey.mjs';

const ids = TESTNET_ANCHORS.map((a) => a.id);
const domains = TESTNET_ANCHORS.map((a) => a.homeDomain);

describe('network separation', () => {
  it('keeps testnet anchors out of the registry', () => {
    expect(registryStats().anchors).toBe(ANCHORS.length);
    expect(getTrackedAnchors().map((a) => a.id)).toEqual(ANCHORS.map((a) => a.id));
    for (const id of ids) {
      expect(ANCHOR_HOME_DOMAINS).not.toHaveProperty(id);
      expect(() => getAnchorById(id)).toThrow();
    }
  });

  it('builds no mainnet page or sitemap entry for them', async () => {
    expect(generateStaticParams().map((p) => p.id)).toEqual(ANCHORS.map((a) => a.id));
    for (const { url } of await sitemap()) {
      for (const id of ids) expect(url).not.toContain(id);
    }
  });

  it('does not allow their hosts to be fetched for mainnet', () => {
    for (const domain of domains) expect(isAllowedAnchorHost(domain)).toBe(false);
  });

  it('leaves them out of the census', async () => {
    const res = await census(new NextRequest('http://localhost/api/v1/anchors/census'));
    const body = await res.text();
    for (const domain of domains) expect(body).not.toContain(domain);
  });

  it('never matches a surveyed testnet domain to a registered anchor', () => {
    const result = { domain: domains[0], sep24: true, sep10: true, withdrawAssets: ['USDC'] };
    const { rows } = buildCensus([result], ANCHORS, '2026-12-22T00:00:00.000Z');
    for (const row of rows) expect(row.registeredAnchorId).toBeNull();
  });
});
