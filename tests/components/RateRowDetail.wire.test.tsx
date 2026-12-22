/**
 * Rows loaded from `GET /api/rates/[corridor]` arrive as JSON, so every `Date`
 * on `AnchorRate` is an ISO string on the wire. These tests feed the hook the
 * real response body as text and render the row detail and quote pill from
 * what the hook hands back (#2381).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { SWRConfig } from 'swr';
import { useAnchorRates } from '@/hooks/useAnchorRates';
import { RateRowDetail } from '@/components/offramp/RateRowDetail';
import { QuotePill } from '@/components/ui/QuotePill';
import type { AnchorRate } from '@/types';

// Copied from production on 2026-12-08:
// GET /api/rates/usdc-brl?amount=100 (errors trimmed).
const UPDATED_AT = '2026-12-08T09:29:42.404Z';
const PROD_BODY = `{"corridorId":"usdc-brl","rates":[{"anchorId":"zeam","anchorName":"Zeam Money","corridorId":"usdc-brl","fee":null,"feeType":"flat","exchangeRate":0.17,"totalReceived":17,"source":"sep38","updatedAt":"${UPDATED_AT}","reputationScore":0,"reputationRank":7}],"pending":[],"bestRateId":"zeam","errors":[]}`;

const fetchMock = vi.fn();

const wrapper = ({ children }: { children: React.ReactNode }) =>
  createElement(
    SWRConfig,
    { value: { provider: () => new Map(), refreshInterval: 0, revalidateOnFocus: false } },
    children
  );

function respondWith(body: string): void {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => JSON.parse(body),
  } as unknown as Response);
}

async function loadFirstRow(): Promise<AnchorRate> {
  const { result } = renderHook(() => useAnchorRates('usdc-brl', '100'), { wrapper });
  await waitFor(() => expect(result.current.rates?.rates.length).toBe(1));
  return result.current.rates!.rates[0]!;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('rate rows loaded from /api/rates/[corridor] (#2381)', () => {
  it('opens the row detail and shows the last-updated time', async () => {
    respondWith(PROD_BODY);
    const row = await loadFirstRow();

    render(
      <table>
        <tbody>
          <RateRowDetail rate={row} currency="BRL" colSpan={6} />
        </tbody>
      </table>
    );

    const label = screen.getByText('Last updated');
    const value = label.nextElementSibling;
    expect(value?.textContent).toBe(new Date(UPDATED_AT).toLocaleTimeString());
  });

  it('hands back updatedAt as a Date', async () => {
    respondWith(PROD_BODY);
    const row = await loadFirstRow();

    expect(row.updatedAt).toBeInstanceOf(Date);
    expect(row.updatedAt.toISOString()).toBe(UPDATED_AT);
  });

  it('hands back expiresAt as a Date when the row carries one', async () => {
    const expiresAt = new Date(Date.now() + 25_000).toISOString();
    respondWith(PROD_BODY.replace(`"updatedAt"`, `"expiresAt":"${expiresAt}","updatedAt"`));
    const row = await loadFirstRow();

    expect(row.expiresAt).toBeInstanceOf(Date);
    expect(row.expiresAt?.toISOString()).toBe(expiresAt);
  });

  it('leaves expiresAt absent when the row has none', async () => {
    respondWith(PROD_BODY);
    const row = await loadFirstRow();

    expect(row.expiresAt).toBeUndefined();
  });

  it('counts a firm quote down from an expiresAt that came over the wire', async () => {
    const expiresAt = new Date(Date.now() + 25_000).toISOString();
    respondWith(PROD_BODY.replace(`"updatedAt"`, `"expiresAt":"${expiresAt}","updatedAt"`));
    const row = await loadFirstRow();

    render(<QuotePill source={row.source} expiresAt={row.expiresAt || undefined} />);

    expect(screen.getByRole('timer').textContent).toMatch(/^Firm · \d+s left$/);
  });
});
