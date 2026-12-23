import type { Metadata } from 'next';
import Link from 'next/link';
import defaultCensus from '@/constants/anchor-census-rows.json';
import { Badge } from '@/components/ui/Badge';
import { LISTED_ANCHORS } from '@/constants/listed-anchors';
import { TESTNET_ANCHORS, anchorNetwork, isKnownBad } from '@/constants/testnet-anchors';
import { NetworkBadge } from '@/components/anchors/NetworkBadge';
import type { Anchor } from '@/types';
import { directoryStatus, type DirectoryStatus } from '@/lib/stellar/anchors';
import type { AnchorCensus, ListedAnchor, ListedAnchorKind, ListedCryptoRail } from '@/types';

export const metadata: Metadata = {
  title: 'Anchor directory',
  description:
    'Filterable directory of every surveyed anchor on the Stellar network, by tier, capabilities and status, plus the operators that issue assets on Stellar or run crypto-only rails.',
};

type CapFilter = 'sep6' | 'sep24' | 'sep31' | 'sep38' | 'sep10';
type FiatFilter = 'fiat' | 'crypto';

interface SearchParams {
  tier?: string;
  kind?: string;
  cap?: string;
  fiat?: string;
  status?: string;
}

interface PageProps {
  searchParams?: Promise<SearchParams> | SearchParams;
  census?: AnchorCensus;
  /** The listed operators to show; the committed registry when omitted. */
  listed?: readonly ListedAnchor[];
  /** The testnet reference anchors to show; the committed registry when omitted. */
  testnet?: readonly Anchor[];
}

const TIER_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'routable', label: 'Routable' },
  { id: 'health-only', label: 'Health-only' },
  { id: 'listed', label: 'Listed' },
] as const;

const CAP_FILTERS: ReadonlyArray<{ id: 'all' | CapFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'sep6', label: 'SEP-6' },
  { id: 'sep24', label: 'SEP-24' },
  { id: 'sep31', label: 'SEP-31' },
  { id: 'sep38', label: 'SEP-38' },
  { id: 'sep10', label: 'SEP-10' },
];

const FIAT_FILTERS: ReadonlyArray<{ id: 'all' | FiatFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'fiat', label: 'Fiat' },
  { id: 'crypto', label: 'Crypto only' },
];

/** The census value each `fiat` param matches; `unknown` rows match neither. */
const FIAT_VALUE: Record<FiatFilter, 'fiat' | 'crypto-only'> = {
  fiat: 'fiat',
  crypto: 'crypto-only',
};

const STATUS_FILTERS: ReadonlyArray<{ id: 'all' | DirectoryStatus; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'ok', label: 'Working' },
  { id: 'failing', label: 'Failing' },
  { id: 'unknown', label: 'Not checked' },
];

const STATUS_BADGE: Record<
  DirectoryStatus,
  { variant: 'success' | 'danger' | 'default'; label: string }
> = {
  ok: { variant: 'success', label: 'working' },
  failing: { variant: 'danger', label: 'failing' },
  unknown: { variant: 'default', label: 'not checked' },
};

const SEP_BADGES = [
  { key: 'sep6', label: '6' },
  { key: 'sep24', label: '24' },
  { key: 'sep31', label: '31' },
  { key: 'sep38', label: '38' },
  { key: 'sep10', label: '10' },
] as const;

const KIND_FILTERS: ReadonlyArray<{ id: 'all' | ListedAnchorKind; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'issuer', label: 'Issuers' },
  { id: 'crypto-rails', label: 'Crypto rails' },
];

const KIND_LABELS: Record<ListedAnchorKind, string> = {
  issuer: 'Issuer',
  'crypto-rails': 'Crypto rails',
};

/** How many asset codes the Assets column spells out before saying "+n more". */
const ASSET_CODES_SHOWN = 6;

/** Shared responsive cell styling: stacks each cell as a two-column labelled row below `sm`. */
const MOBILE_CELL_CLASSES =
  'max-sm:grid max-sm:grid-cols-[7rem_1fr] max-sm:gap-x-3 max-sm:py-1 max-sm:pr-0 max-sm:before:text-fg-muted max-sm:before:font-mono max-sm:before:text-xs max-sm:before:content-[attr(data-label)]';

const FILTER_LINK_SELECTED =
  'border-control-border bg-bg-subtle text-primary-text focus-visible:ring-accent focus-visible:ring-offset-background inline-flex h-11 items-center rounded-sm border px-4 font-mono text-xs tracking-wide focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none';
const FILTER_LINK_IDLE =
  'border-border text-secondary-text hover:text-primary-text hover:border-control-border focus-visible:ring-accent focus-visible:ring-offset-background inline-flex h-11 items-center rounded-sm border px-4 font-mono text-xs tracking-wide transition-colors duration-100 ease-out focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none';

/** The directory URL with every active filter preserved in fixed order. */
function directoryHref(
  params: Partial<Record<'tier' | 'kind' | 'cap' | 'fiat' | 'status', string | undefined>>
): string {
  const query = new URLSearchParams();
  for (const key of ['tier', 'kind', 'cap', 'fiat', 'status'] as const) {
    const val = params[key];
    if (val) query.set(key, val);
  }
  const qs = query.toString();
  return qs ? `/anchors/directory?${qs}` : '/anchors/directory';
}

/** `SEP-6 · deposit BCH, USDT · withdraw BCH, ETH`; a direction with no assets is left out. */
function describeRail(rail: ListedCryptoRail): string {
  const parts = [rail.sep === 'sep6' ? 'SEP-6' : 'SEP-24'];
  if (rail.depositAssets.length > 0) parts.push(`deposit ${rail.depositAssets.join(', ')}`);
  if (rail.withdrawAssets.length > 0) parts.push(`withdraw ${rail.withdrawAssets.join(', ')}`);
  return parts.join(' · ');
}

export default async function AnchorDirectoryPage(props: PageProps) {
  const resolvedParams = props.searchParams ? await props.searchParams : undefined;
  const currentTier =
    typeof resolvedParams?.tier === 'string' &&
    ['routable', 'health-only', 'listed'].includes(resolvedParams.tier)
      ? resolvedParams.tier
      : undefined;

  // Anything but a known kind is "All", as with the tier.
  const currentKind: ListedAnchorKind | undefined =
    resolvedParams?.kind === 'issuer' || resolvedParams?.kind === 'crypto-rails'
      ? resolvedParams.kind
      : undefined;

  const currentCap: CapFilter | undefined =
    typeof resolvedParams?.cap === 'string' &&
    ['sep6', 'sep24', 'sep31', 'sep38', 'sep10'].includes(resolvedParams.cap)
      ? (resolvedParams.cap as CapFilter)
      : undefined;

  const currentFiat: FiatFilter | undefined =
    resolvedParams?.fiat === 'fiat' || resolvedParams?.fiat === 'crypto'
      ? resolvedParams.fiat
      : undefined;

  const currentStatus: DirectoryStatus | undefined =
    resolvedParams?.status === 'ok' ||
    resolvedParams?.status === 'failing' ||
    resolvedParams?.status === 'unknown'
      ? resolvedParams.status
      : undefined;

  const activeParams = {
    tier: currentTier,
    kind: currentKind,
    cap: currentCap,
    fiat: currentFiat,
    status: currentStatus,
  };

  const listedAll = props.listed ?? LISTED_ANCHORS;
  const listedRows = [...listedAll]
    .filter((entry) => currentKind === undefined || entry.kind === currentKind)
    .sort((a, b) => a.name.localeCompare(b.name));
  const issuerCount = listedAll.filter((entry) => entry.kind === 'issuer').length;
  const cryptoOnlyCount = listedAll.length - issuerCount;

  const census = (props.census ?? defaultCensus) as AnchorCensus;
  const allRows = census.rows ?? [];
  // The published census holds working anchors only; offer "Listed" only when a
  // census actually has such rows.
  const hasListed = (census.counts?.listed ?? 0) > 0;
  const rows = allRows.filter((row) => {
    if (currentTier && row.tier !== currentTier) return false;
    if (currentCap && !row.seps?.[currentCap]) return false;
    if (currentFiat && row.fiat !== FIAT_VALUE[currentFiat]) return false;
    if (currentStatus && directoryStatus(row.registeredAnchorId) !== currentStatus) return false;
    return true;
  });

  return (
    <div className="mx-auto max-w-5xl px-4 py-12 sm:py-16">
      <header>
        <h1 className="type-title">Anchor directory</h1>
        <p className="text-secondary-text measure mt-4 text-base">
          Routable anchors maintain live withdrawal rails, and health-only anchors advertise
          transfer SEPs without a proven withdraw rail. Appearing here is not an endorsement.
        </p>
        {census.generatedAt && (
          <p className="text-fg-muted font-mono text-xs tracking-wide mt-2">
            Generated: <time dateTime={census.generatedAt}>{census.generatedAt}</time>
          </p>
        )}

        <div className="mt-8 flex flex-wrap gap-2" role="group" aria-label="Filter anchors by tier">
          {TIER_FILTERS.filter((f) => f.id !== 'listed' || hasListed).map((filter) => {
            const isSelected =
              filter.id === 'all' ? currentTier === undefined : currentTier === filter.id;

            return (
              <Link
                key={filter.id}
                href={directoryHref({
                  ...activeParams,
                  tier: filter.id === 'all' ? undefined : filter.id,
                })}
                aria-current={isSelected ? 'page' : undefined}
                className={isSelected ? FILTER_LINK_SELECTED : FILTER_LINK_IDLE}
              >
                {filter.label}
              </Link>
            );
          })}
        </div>

        <div
          className="mt-3 flex flex-wrap gap-2"
          role="group"
          aria-label="Filter anchors by capability"
        >
          {CAP_FILTERS.map((filter) => {
            const isSelected =
              filter.id === 'all' ? currentCap === undefined : currentCap === filter.id;

            return (
              <Link
                key={filter.id}
                href={directoryHref({
                  ...activeParams,
                  cap: filter.id === 'all' ? undefined : filter.id,
                })}
                aria-current={isSelected ? 'page' : undefined}
                className={isSelected ? FILTER_LINK_SELECTED : FILTER_LINK_IDLE}
              >
                {filter.label}
              </Link>
            );
          })}
        </div>

        <div
          className="mt-3 flex flex-wrap gap-2"
          role="group"
          aria-label="Filter anchors by asset type"
        >
          {FIAT_FILTERS.map((filter) => {
            const isSelected =
              filter.id === 'all' ? currentFiat === undefined : currentFiat === filter.id;

            return (
              <Link
                key={filter.id}
                href={directoryHref({
                  ...activeParams,
                  fiat: filter.id === 'all' ? undefined : filter.id,
                })}
                aria-current={isSelected ? 'page' : undefined}
                className={isSelected ? FILTER_LINK_SELECTED : FILTER_LINK_IDLE}
              >
                {filter.label}
              </Link>
            );
          })}
        </div>

        <div
          className="mt-3 flex flex-wrap gap-2"
          role="group"
          aria-label="Filter anchors by status"
        >
          {STATUS_FILTERS.map((filter) => {
            const isSelected =
              filter.id === 'all' ? currentStatus === undefined : currentStatus === filter.id;

            return (
              <Link
                key={filter.id}
                href={directoryHref({
                  ...activeParams,
                  status: filter.id === 'all' ? undefined : filter.id,
                })}
                aria-current={isSelected ? 'page' : undefined}
                className={isSelected ? FILTER_LINK_SELECTED : FILTER_LINK_IDLE}
              >
                {filter.label}
              </Link>
            );
          })}
        </div>
      </header>

      {allRows.length === 0 ? (
        <p className="text-secondary-text mt-8 text-base">The census has not been generated yet.</p>
      ) : rows.length === 0 ? (
        <p className="text-secondary-text mt-8 text-base">
          No anchors match these filters.{' '}
          <Link
            href="/anchors/directory"
            className="text-primary-text hover:text-accent underline underline-offset-4"
          >
            Clear filters
          </Link>
        </p>
      ) : (
        <div className="border-border mt-8 overflow-x-auto border-t">
          <table
            role="table"
            className="w-full text-sm sm:min-w-[52rem]"
            aria-label="Anchor directory"
          >
            <caption className="sr-only">Anchor directory</caption>
            <thead role="rowgroup" className="max-sm:sr-only">
              <tr
                role="row"
                className="text-fg-muted border-border border-b font-mono text-xs tracking-wide"
              >
                <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                  Domain
                </th>
                <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                  Tier
                </th>
                <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                  Status
                </th>
                <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                  SEPs
                </th>
                <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                  Withdraw assets
                </th>
                <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                  Receive (SEP-31)
                </th>
                <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                  Sources
                </th>
                <th role="columnheader" scope="col" className="py-3 text-left font-medium">
                  Registered
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.map((row) => {
                const statusBadge = STATUS_BADGE[directoryStatus(row.registeredAnchorId)];
                return (
                  <tr
                    key={row.domain}
                    role="row"
                    className="border-border hover:bg-bg-subtle border-b transition-colors duration-100 ease-out max-sm:block max-sm:border-b max-sm:py-3"
                  >
                    <th
                      scope="row"
                      role="rowheader"
                      data-label="Domain"
                      className={`py-4 pr-4 text-left font-normal ${MOBILE_CELL_CLASSES}`}
                    >
                      <a
                        href={`https://${row.domain}/.well-known/stellar.toml`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary-text hover:text-accent min-w-0 break-words font-medium underline underline-offset-4 focus-visible:ring-accent focus-visible:ring-offset-background focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
                      >
                        {row.domain}
                        <span className="sr-only">(opens in a new tab)</span>
                      </a>
                    </th>
                    <td
                      role="cell"
                      data-label="Tier"
                      className={`py-4 pr-4 ${MOBILE_CELL_CLASSES}`}
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        <Badge
                          variant={
                            row.tier === 'routable'
                              ? 'success'
                              : row.tier === 'health-only'
                                ? 'warning'
                                : 'default'
                          }
                        >
                          {row.tier}
                        </Badge>
                        {row.listedKind === 'crypto-rails' && <Badge>Crypto only</Badge>}
                      </div>
                    </td>
                    <td
                      role="cell"
                      data-label="Status"
                      className={`py-4 pr-4 ${MOBILE_CELL_CLASSES}`}
                    >
                      <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
                    </td>
                    <td
                      role="cell"
                      data-label="SEPs"
                      className={`py-4 pr-4 ${MOBILE_CELL_CLASSES}`}
                    >
                      <div className="flex min-w-0 flex-wrap gap-1">
                        {SEP_BADGES.map(({ key, label }) =>
                          row.seps?.[key] ? (
                            <Badge key={key} variant="info">
                              {label}
                            </Badge>
                          ) : null
                        )}
                      </div>
                    </td>
                    <td
                      role="cell"
                      data-label="Withdraw assets"
                      className={`text-secondary-text py-4 pr-4 font-mono text-xs ${MOBILE_CELL_CLASSES}`}
                    >
                      {row.withdrawAssets?.length > 0 ? row.withdrawAssets.join(', ') : '—'}
                    </td>
                    <td
                      role="cell"
                      data-label="Receive (SEP-31)"
                      className={`text-secondary-text py-4 pr-4 font-mono text-xs ${MOBILE_CELL_CLASSES}`}
                    >
                      {row.receiveAssets?.length > 0 ? row.receiveAssets.join(', ') : '—'}
                    </td>
                    <td
                      role="cell"
                      data-label="Sources"
                      className={`text-fg-muted py-4 pr-4 font-mono text-xs ${MOBILE_CELL_CLASSES}`}
                    >
                      {row.sources?.length > 0 ? row.sources.join(', ') : '—'}
                    </td>
                    <td
                      role="cell"
                      data-label="Registered"
                      className={`py-4 ${MOBILE_CELL_CLASSES}`}
                    >
                      {row.registeredAnchorId ? (
                        <Link
                          href={`/anchors/${row.registeredAnchorId}`}
                          className="text-secondary-text hover:text-primary-text font-mono text-xs underline underline-offset-4 focus-visible:ring-accent focus-visible:ring-offset-background focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
                        >
                          view &rarr;
                        </Link>
                      ) : (
                        <span className="text-fg-muted font-mono text-xs">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <section aria-labelledby="listed-heading" className="mt-16">
        <h2 id="listed-heading" className="text-primary-text text-lg font-semibold">
          Issuers and crypto-only anchors
        </h2>
        <p className="text-secondary-text measure mt-2 text-base">
          Operators that issue assets on Stellar or run crypto-only rails, with no fiat payout. They
          are tracked for the record and never used for quotes or routing.
        </p>
        <p className="text-fg-muted mt-2 font-mono text-xs tracking-wide">
          {issuerCount} issuers · {cryptoOnlyCount} crypto-only
        </p>

        <div
          className="mt-6 flex flex-wrap gap-2"
          role="group"
          aria-label="Filter listed operators by kind"
        >
          {KIND_FILTERS.map((filter) => {
            const isSelected =
              filter.id === 'all' ? currentKind === undefined : currentKind === filter.id;

            return (
              <Link
                key={filter.id}
                href={directoryHref({
                  ...activeParams,
                  kind: filter.id === 'all' ? undefined : filter.id,
                })}
                aria-current={isSelected ? 'page' : undefined}
                className={isSelected ? FILTER_LINK_SELECTED : FILTER_LINK_IDLE}
              >
                {filter.label}
              </Link>
            );
          })}
        </div>

        {listedRows.length === 0 ? (
          <p className="text-secondary-text mt-8 text-base">No listed operators yet.</p>
        ) : (
          <div className="border-border mt-8 overflow-x-auto border-t">
            <table
              role="table"
              className="w-full text-sm sm:min-w-[52rem]"
              aria-label="Listed operators"
            >
              <caption className="sr-only">Listed operators</caption>
              <thead role="rowgroup" className="max-sm:sr-only">
                <tr
                  role="row"
                  className="text-fg-muted border-border border-b font-mono text-xs tracking-wide"
                >
                  <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                    Operator
                  </th>
                  <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                    Kind
                  </th>
                  <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                    Domains
                  </th>
                  <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                    Assets
                  </th>
                  <th role="columnheader" scope="col" className="py-3 pr-4 text-left font-medium">
                    Rails
                  </th>
                  <th role="columnheader" scope="col" className="py-3 text-left font-medium">
                    Registered
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {listedRows.map((entry) => {
                  const codes = entry.assets.map((asset) => asset.code);
                  const extra = codes.length - ASSET_CODES_SHOWN;

                  return (
                    <tr
                      key={entry.id}
                      role="row"
                      className="border-border hover:bg-bg-subtle border-b align-top transition-colors duration-100 ease-out max-sm:block max-sm:border-b max-sm:py-3"
                    >
                      <th
                        scope="row"
                        role="rowheader"
                        data-label="Operator"
                        className={`py-4 pr-4 text-left font-normal ${MOBILE_CELL_CLASSES}`}
                      >
                        {entry.orgUrl ? (
                          <a
                            href={entry.orgUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary-text hover:text-accent min-w-0 break-words font-medium underline underline-offset-4 focus-visible:ring-accent focus-visible:ring-offset-background focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
                          >
                            {entry.name}
                            <span className="sr-only">(opens in a new tab)</span>
                          </a>
                        ) : (
                          <span className="text-primary-text min-w-0 break-words font-medium">
                            {entry.name}
                          </span>
                        )}
                      </th>
                      <td
                        role="cell"
                        data-label="Kind"
                        className={`py-4 pr-4 ${MOBILE_CELL_CLASSES}`}
                      >
                        <div className="min-w-0">
                          <Badge>{KIND_LABELS[entry.kind]}</Badge>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="Domains"
                        className={`py-4 pr-4 ${MOBILE_CELL_CLASSES}`}
                      >
                        <ul className="min-w-0 space-y-1">
                          {entry.domains.map((domain) => (
                            <li key={domain} className="break-words">
                              <a
                                href={`https://${domain}/.well-known/stellar.toml`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-secondary-text hover:text-accent font-mono text-xs underline underline-offset-4 focus-visible:ring-accent focus-visible:ring-offset-background focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
                              >
                                {domain}
                                <span className="sr-only">(opens in a new tab)</span>
                              </a>
                            </li>
                          ))}
                        </ul>
                      </td>
                      <td
                        role="cell"
                        data-label="Assets"
                        className={`text-secondary-text py-4 pr-4 font-mono text-xs ${MOBILE_CELL_CLASSES}`}
                      >
                        <span className="min-w-0 break-words">
                          <span className="text-primary-text tabular-nums">{codes.length}</span>{' '}
                          {codes.slice(0, ASSET_CODES_SHOWN).join(', ')}
                          {extra > 0 && <span className="text-fg-muted"> +{extra} more</span>}
                        </span>
                      </td>
                      <td
                        role="cell"
                        data-label="Rails"
                        className={`text-secondary-text py-4 pr-4 font-mono text-xs ${MOBILE_CELL_CLASSES}`}
                      >
                        {entry.kind === 'crypto-rails' && (entry.cryptoRails?.length ?? 0) > 0 ? (
                          <ul className="min-w-0 space-y-1">
                            {entry.cryptoRails!.map((rail) => (
                              <li
                                key={`${rail.sep}-${rail.transferServer}`}
                                className="break-words"
                              >
                                {describeRail(rail)}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td
                        role="cell"
                        data-label="Registered"
                        className={`py-4 ${MOBILE_CELL_CLASSES}`}
                      >
                        {entry.registeredAnchorId ? (
                          <Link
                            href={`/anchors/${entry.registeredAnchorId}`}
                            className="text-secondary-text hover:text-primary-text font-mono text-xs underline underline-offset-4 focus-visible:ring-accent focus-visible:ring-offset-background focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
                          >
                            view &rarr;
                          </Link>
                        ) : (
                          <span className="text-fg-muted font-mono text-xs">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="testnet-heading" className="mt-16">
        <h2 id="testnet-heading" className="text-primary-text text-lg font-semibold">
          Testnet reference anchors
        </h2>
        <p className="text-secondary-text mt-2 max-w-prose text-sm text-pretty">
          Used only by the Full Orbit testnet demo. Never quoted or routed, and never counted in any
          mainnet figure on this site.
        </p>
        <div className="mt-6 overflow-x-auto">
          <table aria-label="Testnet reference anchors" className="w-full text-left text-sm">
            <caption className="sr-only">Testnet reference anchors</caption>
            <thead>
              <tr className="border-border text-fg-muted border-b font-mono text-xs">
                {['Name', 'Domain', 'Network', 'Notes'].map((column) => (
                  <th key={column} scope="col" className="py-3 pr-4 font-normal">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(props.testnet ?? TESTNET_ANCHORS).map((anchor) => (
                <tr key={anchor.id} className="border-border border-b align-top">
                  <th scope="row" className="text-primary-text py-4 pr-4 font-medium">
                    {anchor.name}
                  </th>
                  <td className="text-secondary-text py-4 pr-4 font-mono text-xs break-all">
                    {isKnownBad(anchor) ? (
                      anchor.homeDomain
                    ) : (
                      <a
                        href={`https://${anchor.homeDomain}/.well-known/stellar.toml`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:text-accent focus-visible:ring-accent focus-visible:ring-offset-background underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
                      >
                        {anchor.homeDomain}
                        <span className="sr-only"> (opens in a new tab)</span>
                      </a>
                    )}
                  </td>
                  <td className="py-4 pr-4">
                    <NetworkBadge network={anchorNetwork(anchor)} />
                  </td>
                  <td className="py-4 pr-4">
                    {isKnownBad(anchor) ? (
                      <Badge variant="danger">Known-bad reference</Badge>
                    ) : (
                      <span className="text-fg-muted">&mdash;</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
