'use client';
import { Fragment, useState, useCallback, useMemo, useRef, useEffect } from 'react';
import Link from 'next/link';
import { formatCurrency, formatRate } from '@/lib/utils';
import { isQuoteUnavailable } from '@/lib/quote-availability';
import {
  ariaSortFor,
  nextSortState,
  parseSort,
  serializeSort,
  sortRates,
  SORT_PARAM,
  type RateSortKey,
  type SortState,
} from '@/lib/sort';
import { FUNNEL_EVENTS, trackFunnelEvent } from '@/lib/analytics';
import {
  isIndicativeRateSource,
  type RateComparison,
  type AnchorRate,
  type AnchorRateError,
} from '@/types';
import { Skeleton } from '@/components/ui/Skeleton';
import { QuotePill } from '@/components/ui/QuotePill';
import { AnchorLogo } from '@/components/ui/AnchorLogo';
import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';
import { CopyButton } from '@/components/ui/CopyButton';
import { Sparkline } from '@/components/ui/Sparkline';
import { useRateHistory, describeRateTrend } from '@/hooks/useRateHistory';
import { SortToggle } from './SortToggle';
import { describeRateFailure } from '@/lib/stellar/rate-failure';
import { RateRowDetail } from './RateRowDetail';

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://stellar-intel.vercel.app';

interface RateTableProps {
  rates: RateComparison | undefined;
  isLoading: boolean;
  refreshInflight?: boolean;
  error: string | undefined;
  onSelectAnchor: (rate: AnchorRate) => void;
  /** Disables the off-ramp action (e.g. when the wallet is not on mainnet). */
  executeDisabled?: boolean;
  anchorErrors?: AnchorRateError[];
  /** Re-fetches rates for the current corridor; shown as a CTA on the empty state. */
  onRefresh?: () => void;
}

function RateFailureReason({ reason }: { reason: string }) {
  const { title, ours } = describeRateFailure(reason);
  return (
    <p className="mt-1 max-w-sm text-xs text-pretty text-secondary-text">
      {title}.{ours && ' This one is on our side.'}
    </p>
  );
}

export function RateTable({
  rates,
  anchorErrors = [],
  isLoading,
  refreshInflight,
  error,
  onSelectAnchor,
  executeDisabled,
  onRefresh,
}: RateTableProps) {
  const [expiredAnchorIds, setExpiredAnchorIds] = useState<Set<string>>(new Set());
  // Rolling per-anchor rate history, appended once per SWR revalidation (#792).
  const rateHistory = useRateHistory(rates);
  // Initialised from the URL so a sorted view can be linked and survives a
  // reload (#731). Read lazily rather than in an effect to avoid rendering the
  // default order first and then snapping.
  const [sort, setSort] = useState<SortState | null>(() =>
    typeof window === 'undefined'
      ? null
      : parseSort(new URLSearchParams(window.location.search).get(SORT_PARAM))
  );

  // replaceState rather than push: sorting a table is not a navigation, and
  // filling the back stack with sort states would make Back unusable.
  const applySort = useCallback((key: RateSortKey) => {
    setSort((prev) => {
      const next = nextSortState(prev, key);

      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const encoded = serializeSort(next);
        if (encoded) params.set(SORT_PARAM, encoded);
        else params.delete(SORT_PARAM);

        const query = params.toString();
        window.history.replaceState(null, '', query ? `?${query}` : window.location.pathname);
      }

      return next;
    });
  }, []);
  const [expandedAnchorId, setExpandedAnchorId] = useState<string | null>(null);

  const handleExpire = useCallback((anchorId: string) => {
    setExpiredAnchorIds((prev) => {
      const next = new Set(prev);
      next.add(anchorId);
      return next;
    });
  }, []);

  const sortedRates = useMemo(() => sortRates(rates?.rates ?? [], sort), [rates?.rates, sort]);

  // Savings vs. the worst available rate for the same amount — only
  // meaningful (and only shown) when there are at least two comparable rates.
  const savingsVsWorst = useMemo(() => {
    const available = (rates?.rates ?? []).filter(
      (r) =>
        r.source !== 'unavailable' &&
        r.totalReceived !== null &&
        r.offMarket !== true &&
        !r.quoteRejected
    );
    if (available.length < 2) return null;

    const values = available.map((r) => r.totalReceived!);
    return Math.max(...values) - Math.min(...values);
  }, [rates?.rates]);

  const [announcement, setAnnouncement] = useState('');
  const lastAnnouncedKeyRef = useRef<string | null>(null);
  const lastViewedCorridorRef = useRef<string | null>(null);

  // Fire once per corridor when the rate table first shows results for it.
  useEffect(() => {
    if (!rates?.corridorId) return;
    if (rates.rates.length === 0 && (!rates.pending || rates.pending.length === 0)) return;
    if (lastViewedCorridorRef.current === rates.corridorId) return;
    lastViewedCorridorRef.current = rates.corridorId;
    trackFunnelEvent(FUNNEL_EVENTS.rateTableViewed, { corridor: rates.corridorId });
  }, [rates]);

  useEffect(() => {
    if (!rates || rates.rates.length === 0) return;
    const best = rates.rates.find((r) => r.anchorId === rates.bestRateId);
    if (!best || best.totalReceived == null) return;

    const key = `${best.anchorId}:${best.totalReceived}:${best.exchangeRate ?? ''}`;
    if (lastAnnouncedKeyRef.current === key) return;
    lastAnnouncedKeyRef.current = key;

    const currency = best.corridorId.split('-')[1]?.toUpperCase() ?? '';
    setAnnouncement(
      `Rates updated. Best rate: ${formatCurrency(best.totalReceived, currency)} via ${best.anchorName}.`
    );
  }, [rates]);

  // "Rate moving" badge — flags a >2% shift in the best rate between two
  // revalidations, auto-dismissing after 10s.
  const [volatilityDirection, setVolatilityDirection] = useState<'up' | 'down' | null>(null);
  const prevBestValueRef = useRef<number | null>(null);
  const volatilityTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!rates || rates.rates.length === 0) return;
    const best = rates.rates.find((r) => r.anchorId === rates.bestRateId);
    if (!best || best.totalReceived == null) return;

    const prev = prevBestValueRef.current;
    prevBestValueRef.current = best.totalReceived;
    if (prev === null || prev <= 0) return;

    const changePct = ((best.totalReceived - prev) / prev) * 100;
    if (Math.abs(changePct) <= 2) return;

    setVolatilityDirection(changePct > 0 ? 'up' : 'down');
    if (volatilityTimeoutRef.current) clearTimeout(volatilityTimeoutRef.current);
    volatilityTimeoutRef.current = setTimeout(() => setVolatilityDirection(null), 10_000);
  }, [rates]);

  useEffect(() => {
    return () => {
      if (volatilityTimeoutRef.current) clearTimeout(volatilityTimeoutRef.current);
    };
  }, []);

  if (
    (isLoading || refreshInflight) &&
    (!rates || (rates.rates.length === 0 && !rates.pending?.length))
  ) {
    return (
      <div className="overflow-hidden rounded-xl border border-border">
        <Skeleton rows={5} />
      </div>
    );
  }

  const [sourceCurrency, destCurrency] = (rates?.corridorId ?? '').split('-');
  const anchorCount =
    (rates?.rates.length ?? 0) + anchorErrors.length + (rates?.pending?.length ?? 0);
  const captionText =
    sourceCurrency && destCurrency
      ? `${sourceCurrency.toUpperCase()} to ${destCurrency.toUpperCase()} off-ramp rates — ${anchorCount} anchor${anchorCount === 1 ? '' : 's'}`
      : 'Off-ramp rates';

  return (
    // `relative` keeps the absolutely positioned sr-only text inside the scroll box;
    // without it that text sits past the right edge and widens the whole page.
    <div className="relative overflow-x-auto rounded-xl border border-border">
      <div aria-live="polite" aria-atomic="false" className="sr-only">
        {announcement}
      </div>
      <table className="w-full text-sm">
        <caption className="sr-only">{captionText}</caption>
        <thead>
          <tr className="border-b border-border bg-bg-sunken /50">
            <th scope="col" className="px-4 py-3 text-left font-medium text-secondary-text">
              Anchor
            </th>
            <th
              scope="col"
              aria-sort={ariaSortFor(sort, 'reputation')}
              className="px-4 py-3 text-right font-medium text-secondary-text"
            >
              <SortToggle
                label="Reputation"
                direction={sort?.key === 'reputation' ? sort.direction : null}
                onClick={() => applySort('reputation')}
              />
            </th>
            <th
              scope="col"
              aria-sort={ariaSortFor(sort, 'fee')}
              className="px-4 py-3 text-right font-medium text-secondary-text"
            >
              <SortToggle
                label="Fee"
                direction={sort?.key === 'fee' ? sort.direction : null}
                onClick={() => applySort('fee')}
              />
            </th>
            <th
              scope="col"
              aria-sort={ariaSortFor(sort, 'rate')}
              className="px-4 py-3 text-right font-medium text-secondary-text"
            >
              <SortToggle
                label="Rate"
                direction={sort?.key === 'rate' ? sort.direction : null}
                onClick={() => applySort('rate')}
              />
            </th>
            <th
              scope="col"
              aria-sort={ariaSortFor(sort, 'receive')}
              className="px-4 py-3 text-right font-medium text-secondary-text"
            >
              <SortToggle
                label="You Receive"
                direction={sort?.key === 'receive' ? sort.direction : null}
                onClick={() => applySort('receive')}
              />
            </th>
            <th scope="col" className="px-4 py-3 text-right font-medium text-secondary-text">
              Action
            </th>
          </tr>
        </thead>
        <tbody>
          {!isLoading && error && (
            <tr>
              <td colSpan={6} className="px-4 py-8 text-center">
                <p className="mb-3 text-sm text-status-down">{error}</p>
                <button
                  onClick={() => window.location.reload()}
                  className="text-xs font-medium text-accent underline hover:text-accent"
                >
                  Retry
                </button>
              </td>
            </tr>
          )}

          {!isLoading &&
            !error &&
            rates &&
            rates.rates.length === 0 &&
            anchorErrors.length === 0 &&
            (!rates.pending || rates.pending.length === 0) && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center">
                  <p className="text-sm font-medium text-secondary-text">
                    No rates available
                    {sourceCurrency && destCurrency
                      ? ` for ${sourceCurrency.toUpperCase()}→${destCurrency.toUpperCase()} right now.`
                      : ' for this corridor right now.'}
                  </p>
                  <p className="mt-1 text-xs text-fg-muted">
                    Anchors may be temporarily unavailable. Rates refresh every 30 seconds.
                  </p>
                  <div className="mt-4 flex items-center justify-center gap-3">
                    <a
                      href="#corridor-select"
                      className="text-xs font-medium text-accent underline hover:text-accent dark:text-accent"
                    >
                      Try another corridor
                    </a>
                    {onRefresh && (
                      <button
                        onClick={onRefresh}
                        className="rounded-lg border border-control-border px-3 py-1.5 text-xs font-medium text-secondary-text hover:bg-bg-sunken dark:hover:bg-bg-sunken"
                      >
                        Refresh now
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )}

          {!isLoading &&
            !error &&
            sortedRates.map((rate) => {
              const isExpired = expiredAnchorIds.has(rate.anchorId);
              const isUnavailable = isExpired || isQuoteUnavailable(rate.source, rate.expiresAt);
              const isBest = rate.anchorId === rates?.bestRateId && !isUnavailable;
              const currency = rate.corridorId.split('-')[1]?.toUpperCase() ?? '';
              const isExpanded = expandedAnchorId === rate.anchorId;

              return (
                <Fragment key={rate.anchorId}>
                  <tr
                    className={
                      isBest
                        ? 'border-t border-t-blue-200 border-l-[3px] border-l-green-500 bg-accent-subtle/50 transition-[filter] duration-[120ms] ease-out hover:brightness-[0.98] dark:border-t-blue-900 dark:border-l-green-400  dark:hover:brightness-110'
                        : 'border-t border-border transition-colors duration-[120ms] ease-out hover:bg-black/[0.03]  dark:hover:bg-bg-subtle/5'
                    }
                  >
                    <td className="px-4 py-3">
                      {/* Wraps so the best row's badges never push the action off the table. */}
                      <div className="flex flex-wrap items-center gap-2">
                        <AnchorLogo anchorId={rate.anchorId} anchorName={rate.anchorName} />
                        <Link
                          href={`/anchors/${rate.anchorId}`}
                          className="font-medium text-primary-text hover:underline"
                        >
                          {rate.anchorName}
                        </Link>
                        {rate.unverifiedPayout && (
                          <Tooltip
                            content={
                              <span>
                                This anchor&apos;s payout in {currency} has not been confirmed on
                                its live API. Confirm the amount in the anchor&apos;s flow before
                                sending.
                              </span>
                            }
                          >
                            <Badge variant="warning">Unverified payout</Badge>
                          </Tooltip>
                        )}
                        {rate.quoteRejected && (
                          <Tooltip
                            content={
                              <span>
                                This anchor&apos;s own quote does not add up, so we do not show it.
                                The amount here is our estimate from its published fees.
                              </span>
                            }
                          >
                            <Badge variant="danger">Quote refused</Badge>
                          </Tooltip>
                        )}
                        {rate.offMarket && (
                          <Tooltip
                            content={
                              <span>
                                This quote is{' '}
                                {Math.abs((rate.marketDeviationBps ?? 0) / 100).toFixed(1)}%{' '}
                                {(rate.marketDeviationBps ?? 0) < 0 ? 'below' : 'above'} the market
                                rate. It is probably a pricing error at the anchor, so it is not
                                ranked as the best rate. Confirm the amount in the anchor&apos;s own
                                flow before sending.
                              </span>
                            }
                          >
                            <Badge variant="danger">Off market</Badge>
                          </Tooltip>
                        )}
                        {isBest && (
                          <>
                            <span className="rounded-full bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
                              Best Rate
                            </span>
                            {isIndicativeRateSource(rate.source) && (
                              <span
                                className="text-xs text-fg-muted"
                                title="This anchor's rate is an estimate, not a firm quote — it may change before you withdraw."
                              >
                                based on an indicative rate
                              </span>
                            )}
                            {savingsVsWorst !== null && savingsVsWorst > 0 && (
                              <span className="text-xs font-medium text-status-up">
                                Save {formatCurrency(savingsVsWorst, currency)} vs others
                              </span>
                            )}
                            {volatilityDirection && (
                              <span
                                className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                                  volatilityDirection === 'up'
                                    ? 'bg-accent-subtle text-status-up  '
                                    : 'bg-bg-sunken text-status-down  '
                                }`}
                              >
                                Rate moving {volatilityDirection === 'up' ? '↑' : '↓'}
                              </span>
                            )}
                            {rate.totalReceived !== null && (
                              <CopyButton
                                text={`Best USDC→${currency} rate: ${formatCurrency(rate.totalReceived, currency)} via ${rate.anchorName}. Checked ${new Date().toLocaleString()} on ${SITE_URL}/offramp?corridor=${rate.corridorId}`}
                              />
                            )}
                          </>
                        )}
                        <QuotePill
                          source={isUnavailable ? 'unavailable' : rate.source}
                          expiresAt={rate.expiresAt || undefined}
                          onExpire={() => handleExpire(rate.anchorId)}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {rate.reputationRank != null ? (
                        <span
                          title={`Reputation score: ${((rate.reputationScore ?? 0) * 100).toFixed(1)}%`}
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                            rate.reputationRank === 1
                              ? 'bg-bg-sunken text-status-unknown  '
                              : rate.reputationRank <= 3
                                ? 'bg-accent-subtle text-status-up  '
                                : 'bg-bg-sunken text-secondary-text  '
                          }`}
                        >
                          #{rate.reputationRank}
                        </span>
                      ) : (
                        <span className="text-secondary-text">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-secondary-text">
                      {rate.fee !== null ? formatCurrency(rate.fee, 'USD') : '—'}
                    </td>
                    <td className="px-4 py-3 text-right text-secondary-text">
                      {rate.exchangeRate !== null && rate.exchangeRate > 0
                        ? formatRate(rate.exchangeRate, 'USDC', currency)
                        : '—'}
                      {(() => {
                        const series = rateHistory[`${rate.corridorId}:${rate.anchorId}`];
                        const trend = describeRateTrend(series);
                        // The wrapper holds its height whether or not a chart is
                        // inside it, so rows do not jump when the second data
                        // point arrives a refresh later.
                        return (
                          <div
                            className="mt-1 flex h-4 justify-end"
                            data-testid={`rate-sparkline-${rate.anchorId}`}
                          >
                            {trend && (
                              <>
                                <Sparkline
                                  data={series!}
                                  width={64}
                                  height={16}
                                  className="text-accent"
                                />
                                <span className="sr-only">{trend}</span>
                              </>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-primary-text">
                      {rate.totalReceived !== null
                        ? formatCurrency(rate.totalReceived, currency)
                        : '—'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          onClick={() => setExpandedAnchorId(isExpanded ? null : rate.anchorId)}
                          aria-label={isExpanded ? 'Hide details' : 'Show details'}
                          aria-expanded={isExpanded}
                          className="rounded p-1 text-secondary-text hover:text-secondary-text dark:hover:text-secondary-text"
                        >
                          <svg
                            className={`h-4 w-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={2}
                            aria-hidden="true"
                          >
                            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                          </svg>
                        </button>
                        <button
                          onClick={() => onSelectAnchor(rate)}
                          disabled={isUnavailable || executeDisabled}
                          className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-background transition-colors hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-1 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Off-ramp
                        </button>
                      </div>
                    </td>
                  </tr>
                  {isExpanded && <RateRowDetail rate={rate} currency={currency} colSpan={6} />}
                </Fragment>
              );
            })}

          {!isLoading &&
            !error &&
            anchorErrors.map((anchorError) => (
              <tr
                key={`error-${anchorError.anchorId}`}
                className="border-t border-border"
                title={anchorError.reason}
                aria-label={`${anchorError.anchorName} unavailable: ${anchorError.reason}`}
              >
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <AnchorLogo
                      anchorId={anchorError.anchorId}
                      anchorName={anchorError.anchorName}
                    />
                    <Link
                      href={`/anchors/${anchorError.anchorId}`}
                      className="font-medium text-primary-text hover:underline"
                    >
                      {anchorError.anchorName}
                    </Link>
                    <QuotePill source="unavailable" />
                  </div>
                  <RateFailureReason reason={anchorError.reason} />
                </td>
                <td className="px-4 py-3 text-right text-secondary-text">—</td>
                <td className="px-4 py-3 text-right text-secondary-text">—</td>
                <td className="px-4 py-3 text-right text-secondary-text">—</td>
                <td className="px-4 py-3 text-right text-secondary-text">—</td>
                <td className="px-4 py-3 text-right">
                  {/* Greyed on purpose: disabled controls are exempt from the 4.5:1
                      requirement (WCAG 1.4.3), and meeting it here would make an
                      unavailable action look actionable (#755). */}
                  <button
                    disabled
                    aria-disabled="true"
                    title={anchorError.reason}
                    className="rounded-lg bg-bg-sunken px-3 py-1.5 text-xs font-medium text-fg-muted cursor-not-allowed dark:text-fg-muted"
                  >
                    Unavailable
                  </button>
                </td>
              </tr>
            ))}

          {!isLoading &&
            !error &&
            rates?.pending?.map((pendingAnchor) => (
              <tr
                key={`pending-${pendingAnchor.anchorId}`}
                className="border-t border-border opacity-60"
              >
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <AnchorLogo
                      anchorId={pendingAnchor.anchorId}
                      anchorName={pendingAnchor.anchorName}
                    />
                    <span className="font-medium text-primary-text">
                      {pendingAnchor.anchorName}
                    </span>
                    <span className="rounded-full bg-bg-sunken px-2 py-0.5 text-xs font-medium text-status-unknown">
                      Fetching...
                    </span>
                  </div>
                </td>
                <td className="px-4 py-3 text-right text-secondary-text">—</td>
                <td className="px-4 py-3 text-right text-secondary-text">—</td>
                <td className="px-4 py-3 text-right text-secondary-text">—</td>
                <td className="px-4 py-3 text-right font-medium text-primary-text">—</td>
                <td className="px-4 py-3 text-right">
                  {/* bg-sunken, not border: --border is a divider token and
                      tests/contrast.spec.ts exempts it from the contrast matrix
                      on the grounds that no control uses it. As a fill behind
                      white it measured 1.43:1 in the light theme. */}
                  <button
                    disabled
                    className="rounded-lg bg-bg-sunken px-3 py-1.5 text-xs font-medium text-secondary-text disabled:cursor-not-allowed"
                  >
                    Pending
                  </button>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
