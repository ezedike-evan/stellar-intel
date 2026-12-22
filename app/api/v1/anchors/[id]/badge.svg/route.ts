import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, getClientIp } from '@/lib/api/rate-limit';
import { badgeStatusFor, renderStatusBadge } from '@/lib/badges/anchor-status-badge';
import { getAnchorById, getAnchorHealth } from '@/lib/stellar/anchors';

export const runtime = 'nodejs';

// `withV1` always answers JSON, so an image route builds its own response. The
// headers are the part that makes this safe to embed: the SVG is only ever
// served as an image, never sniffed into HTML, and a CSP that allows nothing but
// inline styles stops any script that did get in.
const SVG_HEADERS = {
  'Content-Type': 'image/svg+xml; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
} as const;

/**
 * `GET /api/v1/anchors/{id}/badge.svg` (#2533): an embeddable status badge,
 * `<img src="…/api/v1/anchors/cowrie/badge.svg">`. It reads the same nightly
 * health ledger as `/api/v1/anchors/{id}/health`.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const rl = await checkRateLimit(getClientIp(request.headers), {
    bucket: 'v1.anchors.badge',
    maxRequests: 300,
  });
  if (!rl.allowed) {
    return new NextResponse('Too many requests', {
      status: 429,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Retry-After': String(rl.retryAfter),
      },
    });
  }

  const { id } = await params;

  let anchorName: string;
  try {
    anchorName = getAnchorById(id).name;
  } catch {
    return new NextResponse(
      renderStatusBadge({ label: 'unknown anchor', status: 'unknown', lastCheckedAt: null }),
      {
        status: 404,
        headers: { ...SVG_HEADERS, 'Cache-Control': 'public, max-age=60' },
      }
    );
  }

  const svg = renderStatusBadge({
    label: anchorName,
    ...badgeStatusFor(getAnchorHealth(id), Date.now()),
  });
  return new NextResponse(svg, {
    status: 200,
    headers: {
      ...SVG_HEADERS,
      'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=600',
    },
  });
}
