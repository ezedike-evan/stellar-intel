/**
 * @vitest-environment node
 *
 * The testnet registry (#2498) stays apart from the mainnet one.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ANCHORS } from '@/constants/anchors';
import {
  TESTNET_ANCHORS,
  KNOWN_BAD_DOMAIN_SUFFIX,
  isKnownBad,
  TESTNET_ANCHOR_ID_PREFIX,
  anchorNetwork,
  anchorsForNetwork,
  findAnchorAnyNetwork,
  networkOfAnchorId,
} from '@/constants/testnet-anchors';
import { InMemoryProbeStore, probeAllAnchors } from '@/lib/reputation/probe';
import { parseAnchors } from '../scripts/validate-anchors.mjs';

describe('testnet anchor registry', () => {
  it('flags every testnet anchor by network and id prefix, with no corridors', () => {
    expect(TESTNET_ANCHORS.length).toBeGreaterThan(0);
    for (const anchor of TESTNET_ANCHORS) {
      expect(anchor.network).toBe('testnet');
      expect(anchor.id.startsWith(TESTNET_ANCHOR_ID_PREFIX)).toBe(true);
      expect(anchor.corridors).toEqual([]);
    }
  });

  it('keeps testnet anchors out of ANCHORS, with ids unique across both', () => {
    for (const anchor of ANCHORS) {
      expect(anchorNetwork(anchor)).toBe('mainnet');
      expect(anchor.id.startsWith(TESTNET_ANCHOR_ID_PREFIX)).toBe(false);
    }
    const ids = [...ANCHORS, ...TESTNET_ANCHORS].map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('resolves the network of an anchor and of an id', () => {
    expect(anchorNetwork({})).toBe('mainnet');
    expect(networkOfAnchorId('cowrie')).toBe('mainnet');
    expect(networkOfAnchorId('testnet-testanchor')).toBe('testnet');
    expect(networkOfAnchorId('nope')).toBeNull();
    expect(findAnchorAnyNetwork('nope')).toBeUndefined();
    expect(anchorsForNetwork('mainnet')).toBe(ANCHORS);
    expect(anchorsForNetwork('testnet')).toBe(TESTNET_ANCHORS);
  });

  it('is invisible to the nightly mainnet validator', () => {
    const parsed = parseAnchors(readFileSync('constants/anchors.ts', 'utf8')) as { id: string }[];
    expect(parsed.length).toBeGreaterThan(0);
    expect(parsed.filter((a) => a.id.startsWith(TESTNET_ANCHOR_ID_PREFIX))).toEqual([]);
  });
});

describe('known-bad reference anchor', () => {
  it('exists only on testnet, under .invalid, with no corridors', () => {
    expect(ANCHORS.filter(isKnownBad)).toEqual([]);
    const bad = TESTNET_ANCHORS.filter(isKnownBad);
    expect(bad.map((a) => a.id)).toEqual(['testnet-broken-anchor']);
    for (const anchor of bad) {
      expect(anchor.network).toBe('testnet');
      expect(anchor.corridors).toEqual([]);
      expect(anchor.homeDomain.endsWith(KNOWN_BAD_DOMAIN_SUFFIX)).toBe(true);
    }
    for (const anchor of TESTNET_ANCHORS.filter((a) => !isKnownBad(a))) {
      expect(anchor.homeDomain.endsWith(KNOWN_BAD_DOMAIN_SUFFIX)).toBe(false);
    }
  });

  it('is recorded as a DNS failure by a real probe run', async () => {
    const samples = await probeAllAnchors(
      new InMemoryProbeStore(),
      {
        fetchToml: async (domain) =>
          domain === 'broken-anchor.invalid'
            ? { ok: false, error: 'getaddrinfo ENOTFOUND broken-anchor.invalid' }
            : { ok: true },
      },
      TESTNET_ANCHORS
    );

    expect([...samples.keys()].sort()).toEqual(['testnet-broken-anchor', 'testnet-testanchor']);
    expect(samples.get('testnet-broken-anchor')).toMatchObject({
      reachable: false,
      failureType: 'dns',
    });
    expect(samples.get('testnet-testanchor')?.reachable).toBe(true);
  });
});
