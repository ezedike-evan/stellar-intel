/**
 * @vitest-environment node
 *
 * Issue #2502 — GET /api/v1/anchors/{id}/health and its `?network=` filter.
 */
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/constants/anchor-health.json', () => ({
  default: {
    thresholdNights: 3,
    updatedAt: '2026-08-26T04:57:02.450Z',
    anchors: {
      cowrie: {
        consecutiveFailures: 0,
        degraded: false,
        lastCheckedAt: '2026-08-26T04:57:02.450Z',
        lastStatus: 'ok',
        lastError: null,
      },
    },
  },
}));

const { GET } = await import('@/app/api/v1/anchors/[id]/health/route');

async function get(id: string, query = '') {
  const response = await GET(
    new NextRequest(`https://stellar-intel.vercel.app/api/v1/anchors/${id}/health${query}`),
    { params: Promise.resolve({ id }) }
  );
  return { status: response.status, body: await response.json() };
}

describe('GET /api/v1/anchors/{id}/health?network=', () => {
  it.each(['', '?network=', '?network=mainnet'])('serves a mainnet anchor for "%s"', async (q) => {
    const { status, body } = await get('cowrie', q);
    expect(status).toBe(200);
    expect(body).toMatchObject({ anchorId: 'cowrie', network: 'mainnet', consecutiveFailures: 0 });
    expect(body.lastCheckedAt).toBe('2026-08-26T04:57:02.450Z');
  });

  it('never returns a testnet anchor unless testnet is asked for', async () => {
    for (const query of ['', '?network=mainnet']) {
      expect(await get('testnet-testanchor', query)).toEqual({
        status: 404,
        body: {
          code: 'NOT_FOUND',
          message: 'Anchor "testnet-testanchor" is a testnet anchor; pass network=testnet.',
        },
      });
    }
  });

  it('returns the unknown shape for a testnet anchor, which has no nightly entry', async () => {
    const { status, body } = await get('testnet-testanchor', '?network=testnet');
    expect(status).toBe(200);
    expect(body).toEqual({
      anchorId: 'testnet-testanchor',
      network: 'testnet',
      status: 'unknown',
      consecutiveFailures: 0,
      degraded: false,
      lastCheckedAt: null,
      lastError: null,
      stale: true,
      switchedOff: false,
    });
  });

  it('404s a mainnet anchor when testnet is asked for', async () => {
    const { status, body } = await get('cowrie', '?network=testnet');
    expect(status).toBe(404);
    expect(body).toEqual({
      code: 'NOT_FOUND',
      message: 'Anchor "cowrie" is a mainnet anchor; pass network=mainnet.',
    });
  });

  it('404s an unknown id on either network', async () => {
    for (const query of ['', '?network=testnet']) {
      const { status, body } = await get('nope', query);
      expect(status).toBe(404);
      expect(body).toEqual({ code: 'NOT_FOUND', message: 'Unknown anchor: "nope"' });
    }
  });

  it('400s an invalid network', async () => {
    expect(await get('cowrie', '?network=x')).toEqual({
      status: 400,
      body: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid network "x" — expected one of mainnet, testnet.',
      },
    });
  });
});
