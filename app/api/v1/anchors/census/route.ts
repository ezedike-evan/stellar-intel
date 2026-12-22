import { NextRequest, NextResponse } from 'next/server';
import { withV1 } from '@/lib/api/v1';
import { parseNetworkParam } from '@/lib/api/network-param';
import census from '@/constants/anchor-census-rows.json';
import type { AnchorCensus, AnchorCensusRow, AnchorNetwork } from '@/types';

export const runtime = 'nodejs';

const VALID_TIERS: ReadonlySet<AnchorCensusRow['tier']> = new Set([
  'routable',
  'health-only',
  'listed',
]);

type CensusRowResponse = AnchorCensusRow & { network: AnchorNetwork };

const EMPTY_COUNTS: AnchorCensus['counts'] = {
  routable: 0,
  healthOnly: 0,
  listed: 0,
  excluded: 0,
};

/**
 * `GET /api/v1/anchors/census[?network=mainnet|testnet][&tier=routable|health-only|listed]` (#1324)
 *
 * Serves the committed anchor census (constants/anchor-census-rows.json, written by
 * `node scripts/anchor-survey.mjs --census-out <path>`, see #1322) so every
 * surveyed anchor — routable, health-only, or merely listed — is queryable,
 * not only the anchors registered in constants/anchors.ts.
 *
 * The survey only reads mainnet, so `network=testnet` is an empty census (#2502).
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withV1(
    request,
    { bucket: 'v1.anchors.census', maxRequests: 60, scope: 'quotes:read' },
    async (ctx) => {
      const parsedNetwork = parseNetworkParam(request.nextUrl.searchParams.get('network'));
      if (!parsedNetwork.ok) {
        return ctx.error('validation_error', parsedNetwork.message, 400);
      }
      const { network } = parsedNetwork;

      const tier = request.nextUrl.searchParams.get('tier');
      if (tier !== null && !VALID_TIERS.has(tier as AnchorCensusRow['tier'])) {
        return ctx.error(
          'validation_error',
          `Invalid tier "${tier}" — expected one of routable, health-only, listed.`,
          400
        );
      }

      const typedCensus = census as AnchorCensus;
      const surveyed = network === 'mainnet' ? typedCensus.rows : [];
      const rows: CensusRowResponse[] = surveyed
        .filter((row) => tier === null || row.tier === tier)
        .map((row) => ({ ...row, network }));

      return {
        status: 200,
        body: {
          generatedAt: typedCensus.generatedAt,
          network,
          counts: network === 'mainnet' ? typedCensus.counts : EMPTY_COUNTS,
          rows,
        },
        headers: {
          'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
          ETag: `"anchor-census-${typedCensus.generatedAt ?? 'empty'}${network === 'testnet' ? '-testnet' : ''}"`,
        },
      };
    }
  );
}
