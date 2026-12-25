import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ANCHORS, CORRIDORS, anchorRole } from '@/constants';
import { recordedCorridorIds } from '@/constants/anchors';
import { quoteDeviationBps, summarizeMarketDeviation } from '@/lib/fx/deviation';
import { buildScorecards, mapOutcomeRows } from '@/lib/reputation/aggregate';
import { getHistoryBuckets } from '@/lib/reputation/buckets';
import { computeQuoteGapStats } from '@/lib/reputation/quote-gap';
import { getDisputeStore, toPublicDisputeItems } from '@/lib/reputation/disputes';
import { getRefundStore } from '@/lib/refunds/store';
import { computeAnchorRefundStats, type AnchorRefundStats } from '@/lib/refunds/anchor-stats';
import { getReputationStore, ReputationStoreUnavailableError } from '@/lib/reputation/store';
import { loadStatusTimeline } from '@/lib/reputation/status-timeline';
import { AnchorProfile, type AnchorProfileData } from '@/components/offramp/AnchorProfile';
import { ScorecardCard } from '@/components/offramp/ScorecardCard';
import { QuoteGapCard } from '@/components/anchors/QuoteGapCard';
import { PriceDeviationChart } from '@/components/anchors/PriceDeviationChart';
import { RetiredWithdrawalNotice } from '@/components/anchors/RetiredWithdrawalNotice';
import { TlsExpiryNotice } from '@/components/anchors/TlsExpiryNotice';
import { loadTlsExpiry } from '@/lib/reputation/tls-expiry-view';
import { TLS_EXPIRY_WARN_DAYS } from '@/lib/reputation/thresholds';
import { AllowanceCheckBadge } from '@/components/anchors/AllowanceCheckBadge';
import { AnchorDiagnosisCard } from '@/components/anchors/AnchorDiagnosisCard';
import { loadAnchorDiagnosis } from '@/lib/reputation/diagnosis';
import { loadAllowanceCheckView } from '@/lib/reputation/allowance-view';
import { ExecutionSlaCard } from '@/components/anchors/ExecutionSlaCard';
import { StatusTimeline } from '@/components/anchors/StatusTimeline';
import { buildExecutionSlaReport } from '@/lib/reputation/execution-sla';
import { anchorNetwork } from '@/constants/testnet-anchors';
import { flags } from '@/lib/flags';
import { buildDatasetJsonLd, serializeJsonLd } from '@/lib/seo/jsonld';
import { loadCorpusCoverage } from '@/lib/reputation/coverage';

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://stellar-intel.vercel.app';
const DEFAULT_TITLE = 'Anchor profile — Stellar Intel';
const DEFAULT_DESCRIPTION =
  'Explore Stellar anchor reputation, corridor coverage, and recent outcomes on Stellar Intel.';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }> | { id: string };
}): Promise<Metadata> {
  const { id } = await params;
  const anchor = ANCHORS.find((item) => item.id === id);
  const title = anchor ? `${anchor.name} — Stellar Intel` : DEFAULT_TITLE;
  const description = anchor
    ? `${anchor.name} reputation, corridor coverage, and recent outcomes on Stellar Intel.`
    : DEFAULT_DESCRIPTION;
  const url = new URL(anchor ? `/anchors/${anchor.id}` : '/anchors', SITE_URL).toString();

  return {
    title,
    description,
    openGraph: {
      type: 'website',
      title,
      description,
      url,
    },
    alternates: {
      canonical: anchor ? `/anchors/${anchor.id}` : '/anchors',
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
    },
  };
}

async function loadAnchorRows(anchorId: string) {
  try {
    return await getReputationStore().query({ anchorId, direction: 'withdraw' });
  } catch (error) {
    // No durable store configured — `next build` prerenders this page with
    // NODE_ENV=production and no DATABASE_URL, which is expected, not a fault.
    // Matched on the error type rather than its message: this used to string-
    // match 'The postgres backend requires a SqlExecutor', which silently
    // stopped matching the moment that message changed.
    if (error instanceof ReputationStoreUnavailableError) {
      return [];
    }

    throw error;
  }
}

/** The last 30 days of recorded prices on the anchor's first corridor. */
async function loadAnchorQuotes(anchorId: string, corridor: string | undefined) {
  if (!corridor) return [];
  try {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    return await getReputationStore().queryQuotes({ anchorId, corridor, since });
  } catch {
    // The market comparison is extra: the page renders without it.
    return [];
  }
}

async function loadAnchorTimeline(domain: string) {
  try {
    return await loadStatusTimeline(getReputationStore(), domain);
  } catch (error) {
    if (error instanceof ReputationStoreUnavailableError) {
      return null;
    }

    throw error;
  }
}

export const revalidate = 300;

export function generateStaticParams(): Array<{ id: string }> {
  return ANCHORS.map((anchor) => ({ id: anchor.id }));
}

export default async function AnchorDetailPage({
  params,
}: {
  params: Promise<{ id: string }> | { id: string };
}) {
  const { id } = await params;
  const anchor = ANCHORS.find((item) => item.id === id);
  if (!anchor) notFound();

  const rows = await loadAnchorRows(anchor.id);
  const allowance = await loadAllowanceCheckView(anchor.id);
  const diagnosis = await loadAnchorDiagnosis(anchor);
  const tls = await loadTlsExpiry(anchor);
  const quotes = await loadAnchorQuotes(anchor.id, recordedCorridorIds(anchor)[0]);
  const marketDeviation = summarizeMarketDeviation(quotes);
  const priceCorridor = recordedCorridorIds(anchor)[0];
  const deviationPoints = quotes.flatMap((quote) => {
    const deviationBps = quoteDeviationBps(quote.totalPrice, quote.referenceMid);
    return deviationBps === null ? [] : [{ observedAt: quote.observedAt, deviationBps }];
  });
  const timeline = await loadAnchorTimeline(anchor.serviceDomain ?? anchor.homeDomain);
  const outcomeRows = mapOutcomeRows(rows);
  const history = getHistoryBuckets(anchor.id, '30d', outcomeRows);

  // The most recently mirrored-to-Soroban row for this anchor: real on-chain
  // tx hash + when the publisher submitted it (packages/publisher writes
  // oracle_tx_hash/published_at back to outcome_log after submit_outcome).
  // Distinct from stellar_transaction_id, which is the off-chain settlement
  // payment the reconciler looks up on Horizon.
  const lastPublished = [...rows]
    .reverse()
    .find((row) => row.oracleTxHash !== null && row.publishedAt !== null);

  const quoteGap = computeQuoteGapStats(rows, { windowDays: 30 });

  const scorecards = buildScorecards(outcomeRows, Date.now(), lastPublished?.publishedAt ?? null);

  // Real disputes from the dispute store (DSP010). A refunded or failed outcome is not a dispute,
  // so outcome rows are never shown here. A store that cannot be read shows none rather than
  // failing the page.
  let disputes: AnchorProfileData['disputes'] = [];
  try {
    disputes = toPublicDisputeItems(await getDisputeStore().list(), anchor.id);
  } catch {
    disputes = [];
  }

  const score = scorecards[30].state === 'ok' ? scorecards[30].fillRate : null;

  // The anchor's refund record over 90 days (RFD011): read-only, never part of
  // the score. A refund store that cannot be read shows "No refund data."
  let refunds: AnchorRefundStats | null = null;
  try {
    const openedSince = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    const cases = await getRefundStore().list({ anchorId: anchor.id, openedSince });
    refunds = computeAnchorRefundStats(cases);
  } catch {
    refunds = null;
  }

  const profileData: AnchorProfileData = {
    id: anchor.id,
    name: anchor.name,
    homeDomain: anchor.homeDomain,
    role: anchorRole(anchor),
    score,
    sampleSize: scorecards[30].state === 'ok' ? scorecards[30].sampleSize : rows.length,
    corridors: anchor.corridors
      .map((corridorId) => {
        const corridor = CORRIDORS.find((item) => item.id === corridorId);
        if (!corridor) return null;
        return {
          id: corridor.id,
          from: corridor.from,
          to: corridor.to,
          countryName: corridor.countryName,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null),
    history: history.buckets,
    disputes,
    oracleTxId: lastPublished?.oracleTxHash ?? null,
    refunds,
    network: anchorNetwork(anchor),
  };

  // Behind a flag until anchors have settlement volume (SLA006). Built from the
  // rows already loaded above, so it adds no store query.
  const slaReport = flags.executionSla ? buildExecutionSlaReport(rows, anchor.id) : null;

  const coverage = await loadCorpusCoverage([anchor.id]);
  const jsonLd = buildDatasetJsonLd({
    url: `${SITE_URL}/anchors/${anchor.id}`,
    name: `${anchor.name} — anchor health record`,
    description:
      `Public health and reputation record for ${anchor.name}, a Stellar off-ramp anchor: ` +
      'fill rate, settlement time and slippage from on-chain settled transactions, and live quote health.',
    temporalCoverage: coverage.temporalCoverage,
    totalSamples: coverage.totalSamples,
    updateFrequency: 'PT5M',
    license: 'https://creativecommons.org/licenses/by/4.0/',
    dateModified: new Date().toISOString(),
    about: { name: anchor.name, url: `https://${anchor.homeDomain}` },
  });

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8">
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />
      <AnchorProfile
        data={profileData}
        notice={
          <>
            <RetiredWithdrawalNotice anchor={anchor} />
            <TlsExpiryNotice
              domain={anchor.serviceDomain ?? anchor.homeDomain}
              view={tls}
              warnBelowDays={TLS_EXPIRY_WARN_DAYS}
            />
          </>
        }
      />
      <AnchorDiagnosisCard diagnosis={diagnosis} />
      <StatusTimeline days={timeline} />
      <AllowanceCheckBadge view={allowance} />
      <ScorecardCard
        anchorId={anchor.id}
        window="30d"
        latestOracleTxHash={lastPublished?.oracleTxHash ?? undefined}
      />
      {slaReport && <ExecutionSlaCard report={slaReport} />}
      <QuoteGapCard {...quoteGap} marketDeviation={marketDeviation} />
      {priceCorridor && <PriceDeviationChart corridor={priceCorridor} points={deviationPoints} />}
    </div>
  );
}
