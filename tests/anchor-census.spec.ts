import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import census from '@/constants/anchor-census-rows.json';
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
