import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import census from '@/constants/anchor-census-rows.json';
import { ANCHORS } from '@/constants/anchors';
import { LISTED_ANCHORS } from '@/constants/listed-anchors';
import type { AnchorCensus } from '@/types';
import { KNOWN_IMPERSONATORS } from '../scripts/lib/impersonation.mjs';

// #1322 (ANC054) — the committed census file must always satisfy the
// `AnchorCensus` shape from types/index.ts, even before the re-crawl workflow
// (ANC055) has ever populated it.

const AnchorCensusRowSchema = z.object({
  domain: z.string(),
  tier: z.enum(['routable', 'health-only', 'listed']),
  seps: z.object({
    sep6: z.boolean(),
    sep24: z.boolean(),
    sep31: z.boolean(),
    sep38: z.boolean(),
    sep10: z.boolean(),
  }),
  capabilities: z.record(z.string(), z.boolean()).nullable().optional(),
  fiat: z.enum(['fiat', 'crypto-only', 'unknown']).optional(),
  fiatAssets: z.array(z.string()).optional(),
  withdrawAssets: z.array(z.string()),
  depositAssets: z.array(z.string()),
  receiveAssets: z.array(z.string()),
  sources: z.array(z.string()),
  registeredAnchorId: z.string().nullable(),
  listedAnchorId: z.string().nullable(),
  listedKind: z.enum(['issuer', 'crypto-rails']).nullable(),
  checkedAt: z.string(),
});

const AnchorCensusSchema = z.object({
  generatedAt: z.string().nullable(),
  sources: z.array(z.string()),
  counts: z.object({
    routable: z.number(),
    healthOnly: z.number(),
    listed: z.number(),
    excluded: z.number(),
  }),
  rows: z.array(AnchorCensusRowSchema),
});

describe('constants/anchor-census-rows.json', () => {
  it('satisfies the AnchorCensus shape', () => {
    expect(() => AnchorCensusSchema.parse(census)).not.toThrow();
  });

  // These hold for the empty file and for a surveyed one, so a hand edit or a
  // partial regeneration cannot ship inconsistent counts or dangling ids.
  const data = census as AnchorCensus;

  it('dates every row no later than the census', () => {
    if (data.rows.length === 0) return;
    expect(Number.isNaN(Date.parse(data.generatedAt ?? ''))).toBe(false);
    for (const row of data.rows) {
      expect(Date.parse(row.checkedAt)).toBeLessThanOrEqual(Date.parse(data.generatedAt!));
    }
  });

  it('counts its rows by tier', () => {
    const count = (tier: string) => data.rows.filter((row) => row.tier === tier).length;
    expect(data.counts.routable).toBe(count('routable'));
    expect(data.counts.healthOnly).toBe(count('health-only'));
    expect(data.counts.listed).toBe(count('listed'));
    expect(Number.isInteger(data.counts.excluded) && data.counts.excluded >= 0).toBe(true);
  });

  it('lists each domain once, in lower case', () => {
    const domains = data.rows.map((row) => row.domain);
    expect(domains).toEqual(domains.map((d) => d.toLowerCase()));
    expect(new Set(domains).size).toBe(domains.length);
  });

  it('points only at anchors that exist', () => {
    // One anchor can have two rows: its home domain and its service domain.
    for (const row of data.rows) {
      if (row.registeredAnchorId) {
        const anchor = ANCHORS.find((a) => a.id === row.registeredAnchorId);
        expect([anchor?.homeDomain, anchor?.serviceDomain]).toContain(row.domain);
      }
      if (row.listedAnchorId) {
        expect(LISTED_ANCHORS.map((l) => l.id)).toContain(row.listedAnchorId);
      }
      expect(Boolean(row.listedKind)).toBe(Boolean(row.listedAnchorId));
    }
  });

  // Not every routable anchor is registered here, so registration is not required.
  it('calls a row routable only with a transfer rail', () => {
    for (const row of data.rows.filter((r) => r.tier === 'routable')) {
      expect(row.seps.sep6 || row.seps.sep24).toBe(true);
    }
  });

  it('carries capabilities that agree with its SEP flags, and a fiat verdict', () => {
    for (const row of data.rows) {
      expect(['fiat', 'crypto-only', 'unknown']).toContain(row.fiat);
      expect(row).toHaveProperty('capabilities');
      for (const [sep, supported] of Object.entries(row.seps)) {
        if (row.capabilities) {
          expect(row.capabilities[sep as keyof typeof row.seps]).toBe(supported);
        }
      }
    }
  });

  it('is committed filled, with counts that match its rows', () => {
    expect(new Date(census.generatedAt).toISOString()).toBe(census.generatedAt);
    expect(census.rows.length).toBeGreaterThan(0);
    const { routable, healthOnly, listed } = census.counts;
    expect(routable + healthOnly + listed).toBe(census.rows.length);
  });

  it('publishes working anchors only, and no known impersonator', () => {
    expect(census.rows.filter((r) => r.tier === 'listed')).toEqual([]);
    expect(census.rows.filter((r) => KNOWN_IMPERSONATORS.has(r.domain))).toEqual([]);
  });
});
