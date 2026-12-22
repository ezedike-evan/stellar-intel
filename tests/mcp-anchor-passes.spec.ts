import { describe, it, expect } from 'vitest';
import { AllowanceVerdictSchema, checkAnchorPasses } from '@/lib/mcp/tools/anchor-passes';

const deps = {
  getLedgerEntry: () => undefined,
  store: null,
  resolveRates: async () => {
    throw new Error('no quotes');
  },
};

describe('intel.anchor.passes (#2472)', () => {
  it.each([
    ['NTOKENS', 'ntokens'],
    ['ntokens.com', 'ntokens'],
    ['ntokens-box.bpventures.us', 'ntokens'],
  ])('resolves %s', async (anchor, id) => {
    const verdict = await checkAnchorPasses({ anchor }, deps);
    expect(verdict.anchorId).toBe(id);
    expect(verdict.record).not.toBeNull();
    expect(() => AllowanceVerdictSchema.parse(verdict)).not.toThrow();
  });

  it('answers an unknown anchor with a structured no', async () => {
    const verdict = await checkAnchorPasses({ anchor: 'nobody.example' }, deps);
    expect(verdict.passes).toBe(false);
    expect(verdict.reasons.map((r) => r.code)).toEqual(['ANCHOR_UNKNOWN']);
    expect(() => AllowanceVerdictSchema.parse(verdict)).not.toThrow();
  });
});
