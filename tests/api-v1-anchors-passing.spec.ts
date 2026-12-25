// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/reputation/allowance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/reputation/allowance')>()),
  evaluateCorridorAllowance: vi.fn(),
}));

import { GET } from '@/app/api/v1/anchors/passing/route';
import { evaluateCorridorAllowance, UnknownCorridorError } from '@/lib/reputation/allowance';

const evaluate = vi.mocked(evaluateCorridorAllowance);
const get = (query: string) =>
  GET(new NextRequest(`http://localhost/api/v1/anchors/passing${query}`));

describe('GET /api/v1/anchors/passing', () => {
  const body = { corridor: 'usdc-brl', passing: [], failing: [] } as never;
  beforeEach(() => {
    evaluate.mockReset().mockResolvedValue(body);
  });

  it('returns the evaluation and passes thresholds through', async () => {
    const res = await get('?corridor=usdc-brl&maxDeviationBps=300');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(body);
    expect(evaluate).toHaveBeenCalledWith('usdc-brl', {
      maxStalenessSeconds: 3600,
      maxDeviationBps: 300,
    });
  });

  it.each([
    '',
    '?corridor=usdc-brl&maxDeviationBps=-1',
    '?corridor=usdc-brl&maxDeviationBps=1.5',
    '?corridor=usdc-brl&maxStalenessSeconds=10',
  ])('answers 400 for "%s"', async (query) => {
    const res = await get(query);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('validation_error');
  });

  it('answers 400 for an unknown corridor', async () => {
    evaluate.mockRejectedValue(new UnknownCorridorError('nope'));
    expect((await get('?corridor=nope')).status).toBe(400);
  });
});
