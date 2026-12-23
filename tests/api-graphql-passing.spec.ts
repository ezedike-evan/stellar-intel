// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/reputation/allowance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/reputation/allowance')>()),
  evaluateCorridorAllowance: vi.fn(),
}));

import { POST } from '@/app/api/graphql/route';
import { evaluateCorridorAllowance, UnknownCorridorError } from '@/lib/reputation/allowance';
import { clearRateLimitStore } from '@/lib/api/rate-limit';

const evaluate = vi.mocked(evaluateCorridorAllowance);

async function ask(query: string) {
  const res = await POST(
    new NextRequest('http://localhost/api/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query }),
    })
  );
  return res.json();
}

const query = (args: string) =>
  `{ passing(${args}) { corridor passing { anchorId passes } failing { anchorId } } }`;

describe('Query.passing', () => {
  beforeEach(() => {
    clearRateLimitStore();
    evaluate.mockReset().mockResolvedValue({
      corridor: 'usdc-brl',
      passing: [{ anchorId: 'a', passes: true }],
      failing: [],
    } as never);
  });

  it('returns the evaluation, with defaults for omitted thresholds', async () => {
    const body = await ask(query('corridor: "usdc-brl", maxDeviationBps: 300'));
    expect(body.data.passing.passing).toEqual([{ anchorId: 'a', passes: true }]);
    expect(evaluate).toHaveBeenCalledWith('usdc-brl', {
      maxStalenessSeconds: 3600,
      maxDeviationBps: 300,
    });
  });

  it('reports an unknown corridor or a bad threshold as BAD_USER_INPUT', async () => {
    const low = await ask(query('corridor: "usdc-brl", maxDeviationBps: -1'));
    expect(low.errors[0].extensions.code).toBe('BAD_USER_INPUT');

    evaluate.mockRejectedValue(new UnknownCorridorError('nope'));
    const unknown = await ask(query('corridor: "nope"'));
    expect(unknown.errors[0].extensions.code).toBe('BAD_USER_INPUT');
  });
});
