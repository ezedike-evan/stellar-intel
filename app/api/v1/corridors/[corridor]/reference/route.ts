import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withV1 } from '@/lib/api/v1';
import { cachedReferenceMidPrice } from '@/lib/fx/reference-mid';
import {
  getCorridorAsset,
  getCorridorById,
  isValidCorridorId,
  sep38AssetId,
} from '@/lib/stellar/anchors';

export const runtime = 'nodejs';

const ParamsSchema = z.object({
  corridor: z.string().min(1),
});

/**
 * The market reference rate behind the "off market" and "fairly priced" verdicts
 * for a corridor: fiat per 1 unit of the sold asset, where it came from, and when
 * it was read. Published so anyone can check a verdict against their own source.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ corridor: string }> }
): Promise<NextResponse> {
  return withV1(
    request,
    { bucket: 'v1.corridors.reference', maxRequests: 90, scope: 'quotes:read' },
    async (ctx) => {
      const parsed = ParamsSchema.safeParse(await params);
      if (!parsed.success || !isValidCorridorId(parsed.data.corridor)) {
        return ctx.error('validation_error', 'Invalid corridor ID', 400);
      }

      const { corridor } = parsed.data;
      const asset = getCorridorAsset(corridor);
      const fiat = getCorridorById(corridor).to;

      try {
        const reference = await cachedReferenceMidPrice(
          {
            code: asset.code,
            issuer: asset.issuer,
            peg: asset.peg !== 'USD' ? asset.peg : null,
          },
          fiat
        );
        return {
          status: 200,
          body: {
            corridor,
            sellAsset: sep38AssetId(asset),
            fiat,
            price: reference.price,
            source: reference.source,
            detail: reference.detail,
            fetchedAt: new Date().toISOString(),
            asOfMinute: reference.asOfMinute,
          },
          headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Reference rate unavailable';
        return ctx.error('upstream_unavailable', message, 502);
      }
    }
  );
}
