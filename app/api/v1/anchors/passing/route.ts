import { NextRequest, NextResponse } from 'next/server';
import { withV1 } from '@/lib/api/v1';
import {
  evaluateCorridorAllowance,
  DEFAULT_ALLOWANCE_THRESHOLDS,
  UnknownCorridorError,
} from '@/lib/reputation/allowance';

export const runtime = 'nodejs';

const BOUNDS = {
  maxStalenessSeconds: [60, 604800],
  maxDeviationBps: [0, 10000],
} as const;

/** `GET /api/v1/anchors/passing?corridor=usdc-brl`: the corridor allowance check. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withV1(
    request,
    { bucket: 'v1.anchors.passing', maxRequests: 60, scope: 'quotes:read' },
    async (ctx) => {
      const params = request.nextUrl.searchParams;
      const corridor = params.get('corridor');
      if (!corridor) {
        return ctx.error('validation_error', 'The corridor query parameter is required.', 400);
      }

      const thresholds = { ...DEFAULT_ALLOWANCE_THRESHOLDS };
      for (const name of ['maxStalenessSeconds', 'maxDeviationBps'] as const) {
        const raw = params.get(name);
        if (raw === null) continue;
        const [min, max] = BOUNDS[name];
        const value = Number(raw);
        if (!/^\d+$/.test(raw) || value < min || value > max) {
          return ctx.error(
            'validation_error',
            `${name} must be an integer from ${min} to ${max}.`,
            400
          );
        }
        thresholds[name] = value;
      }

      try {
        return {
          status: 200,
          body: await evaluateCorridorAllowance(corridor, thresholds),
          headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=120' },
        };
      } catch (err) {
        if (err instanceof UnknownCorridorError) {
          return ctx.error('validation_error', err.message, 400);
        }
        throw err;
      }
    }
  );
}
