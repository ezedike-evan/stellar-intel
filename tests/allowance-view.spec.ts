import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/reputation/allowance', () => ({
  loadAllowanceRecord: vi.fn(async () => null),
  evaluateAllowance: vi.fn(),
}));

import { loadAllowanceCheckView } from '@/lib/reputation/allowance-view';
import { evaluateAllowance } from '@/lib/reputation/allowance';

const evaluate = vi.mocked(evaluateAllowance);
const record = { checkedAt: '2026-12-15T00:00:00.000Z' };

describe('loadAllowanceCheckView', () => {
  it('maps a failing verdict, keeping the checks that held', async () => {
    evaluate.mockReturnValue({
      passes: false,
      reasons: [{ code: 'RECORD_STALE', detail: 'old' }],
      checks: { clean: true, fresh: false, fairlyPriced: true },
      record,
    } as never);

    const view = await loadAllowanceCheckView('cowrie');
    expect(view.passes).toBe(false);
    expect(view.reasons.map((r) => [r.code, r.ok])).toEqual([
      ['RECORD_STALE', false],
      ['ANCHOR_HEALTHY', true],
      ['PRICE_ON_MARKET', true],
    ]);
    expect(view.checkedAt).toBe(record.checkedAt);
  });

  it('has no verdict when the evaluator throws', async () => {
    evaluate.mockImplementation(() => {
      throw new Error('rpc down');
    });
    await expect(loadAllowanceCheckView('cowrie')).resolves.toEqual({
      passes: null,
      reasons: [],
      checkedAt: null,
    });
  });
});
