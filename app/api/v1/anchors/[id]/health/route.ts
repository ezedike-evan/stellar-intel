import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { checkRateLimit, getClientIp } from '@/lib/api/rate-limit';
import { parseNetworkParam } from '@/lib/api/network-param';
import { withRequestLogger } from '@/lib/logger';
import { anchorNetwork, findAnchorAnyNetwork } from '@/constants/testnet-anchors';
import { getAnchorHealth } from '@/lib/stellar/anchors';
import type { AnchorHealth } from '@/lib/stellar/anchors';
import type { AnchorNetwork } from '@/types';

const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;

interface AnchorHealthResponse {
  anchorId: string;
  network: AnchorNetwork;
  status: AnchorHealth['lastStatus'] | 'stale';
  consecutiveFailures: number;
  degraded: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  stale: boolean;
  /** True when the anchor is switched off and no longer probed; the fields above are its last real check. */
  switchedOff: boolean;
}

const ParamsSchema = z.object({
  id: z.string().min(1),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  return withRequestLogger(request, 'api.v1.anchor.health', async (logger) => {
    const ip = getClientIp(request.headers);

    const rl = await checkRateLimit(ip);
    if (!rl.allowed) {
      logger.warn({ event: 'rate_limit_exceeded', ip, retryAfter: rl.retryAfter });
      return NextResponse.json(
        { error: 'Too many requests', retryAfter: rl.retryAfter },
        {
          status: 429,
          headers: {
            'Retry-After': String(rl.retryAfter),
            'X-RateLimit-Remaining': '0',
          },
        }
      );
    }

    const resolvedParams = await params;
    const parsed = ParamsSchema.safeParse(resolvedParams);
    if (!parsed.success) {
      return NextResponse.json(
        { code: 'VALIDATION_ERROR', message: 'Invalid anchor ID' },
        { status: 400 }
      );
    }

    const { id } = parsed.data as { id: string };

    const parsedNetwork = parseNetworkParam(request.nextUrl.searchParams.get('network'));
    if (!parsedNetwork.ok) {
      return NextResponse.json(
        { code: 'VALIDATION_ERROR', message: parsedNetwork.message },
        { status: 400 }
      );
    }

    const anchor = findAnchorAnyNetwork(id);
    if (!anchor) {
      return NextResponse.json(
        { code: 'NOT_FOUND', message: `Unknown anchor: "${id}"` },
        { status: 404 }
      );
    }

    const network = anchorNetwork(anchor);
    if (network !== parsedNetwork.network) {
      return NextResponse.json(
        {
          code: 'NOT_FOUND',
          message: `Anchor "${id}" is a ${network} anchor; pass network=${network}.`,
        },
        { status: 404 }
      );
    }

    const health = getAnchorHealth(id);

    if (!health) {
      const response: AnchorHealthResponse = {
        anchorId: id,
        network,
        status: 'unknown',
        consecutiveFailures: 0,
        degraded: false,
        lastCheckedAt: null,
        lastError: null,
        stale: true,
        switchedOff: false,
      };

      logger.info({ event: 'health_returned', anchorId: id, status: 'unknown' });
      return NextResponse.json(response, {
        headers: {
          'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
          'X-RateLimit-Remaining': String(rl.remaining),
        },
      });
    }

    const lastCheckedMs = health.lastCheckedAt ? new Date(health.lastCheckedAt).getTime() : 0;
    const isStale = lastCheckedMs === 0 || Date.now() - lastCheckedMs > STALE_THRESHOLD_MS;
    // A switched-off anchor is not probed any more, so its last check is old by design.
    // `status` keeps its existing values so no client breaks; `switchedOff` says why.
    const switchedOff = health.switchedOff === true;

    const status = isStale ? 'stale' : (health.lastStatus as AnchorHealthResponse['status']);

    const response: AnchorHealthResponse = {
      anchorId: id,
      network,
      status,
      consecutiveFailures: health.consecutiveFailures,
      degraded: health.degraded,
      lastCheckedAt: health.lastCheckedAt,
      lastError: health.lastError,
      stale: isStale,
      switchedOff,
    };

    logger.info({ event: 'health_returned', anchorId: id, status, stale: isStale });
    return NextResponse.json(response, {
      headers: {
        'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
        'X-RateLimit-Remaining': String(rl.remaining),
      },
    });
  });
}
