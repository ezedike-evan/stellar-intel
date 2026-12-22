/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { AnchorHealth } from '@/lib/stellar/anchors';

const mocks = vi.hoisted(() => ({
  getAnchorHealth: vi.fn(),
  checkRateLimit: vi.fn(),
}));

vi.mock('@/lib/stellar/anchors', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/stellar/anchors')>();
  return { ...actual, getAnchorHealth: mocks.getAnchorHealth };
});

vi.mock('@/lib/api/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/rate-limit')>();
  return { ...actual, checkRateLimit: mocks.checkRateLimit };
});

import { GET } from '@/app/api/v1/anchors/[id]/badge.svg/route';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');

function health(over: Partial<AnchorHealth> = {}): AnchorHealth {
  return {
    consecutiveFailures: 0,
    degraded: false,
    lastCheckedAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
    lastStatus: 'ok',
    lastError: null,
    ...over,
  };
}

function call(id: string) {
  const request = new NextRequest(`http://localhost/api/v1/anchors/${id}/badge.svg`);
  return GET(request, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  mocks.getAnchorHealth.mockReset().mockReturnValue(health());
  mocks.checkRateLimit
    .mockReset()
    .mockResolvedValue({ allowed: true, remaining: 299, retryAfter: 0, limit: 300 });
});

describe('GET /api/v1/anchors/{id}/badge.svg', () => {
  it('serves a working badge for a registered anchor with a fresh ok check', async () => {
    const res = await call('cowrie');
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/svg+xml; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe(
      'public, max-age=300, s-maxage=300, stale-while-revalidate=600'
    );
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'"
    );
    expect(body.startsWith('<svg')).toBe(true);
    expect(body).toContain('Cowrie Exchange');
    expect(body).toContain('working · 2026-12-10');
    expect(mocks.getAnchorHealth).toHaveBeenCalledWith('cowrie');
  });

  it('reads an anchor flagged degraded as down', async () => {
    mocks.getAnchorHealth.mockReturnValue(health({ degraded: true, lastStatus: 'fail' }));

    const body = await (await call('cowrie')).text();

    expect(body).toContain('down · 2026-12-10');
    expect(body).not.toContain('working');
  });

  it('reads a ledger with no entry for the anchor as unknown', async () => {
    mocks.getAnchorHealth.mockReturnValue(undefined);

    const res = await call('cowrie');

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('>unknown</text>');
    expect(body).not.toContain('·');
  });

  it('answers an unknown id with a 404 badge that is still an image and still cacheable for a minute', async () => {
    const res = await call('no-such-anchor');
    const body = await res.text();

    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toBe('image/svg+xml; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'"
    );
    expect(body).toContain('unknown anchor');
    expect(mocks.getAnchorHealth).not.toHaveBeenCalled();
  });

  it('never reflects the requested id into the image', async () => {
    const body = await (await call('"><script>alert(1)</script>')).text();

    expect(body).toContain('unknown anchor');
    expect(body).not.toContain('script');
  });

  it('answers 429 text/plain with Retry-After when the rate limit is exhausted', async () => {
    mocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfter: 42,
      limit: 300,
    });

    const res = await call('cowrie');

    expect(res.status).toBe(429);
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('Retry-After')).toBe('42');
    expect(await res.text()).toBe('Too many requests');
    expect(mocks.getAnchorHealth).not.toHaveBeenCalled();
  });

  it('limits the badge in its own bucket at 300 requests', async () => {
    await call('cowrie');

    expect(mocks.checkRateLimit).toHaveBeenCalledWith(expect.any(String), {
      bucket: 'v1.anchors.badge',
      maxRequests: 300,
    });
  });
});
