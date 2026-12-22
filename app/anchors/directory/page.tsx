import type { Metadata } from 'next';
import Link from 'next/link';
import defaultCensus from '@/constants/anchor-census-rows.json';
import { Badge } from '@/components/ui/Badge';
import { LISTED_ANCHORS } from '@/constants/listed-anchors';
import { directoryStatus, type DirectoryStatus } from '@/lib/stellar/anchors';
import type { AnchorCensus, ListedAnchor, ListedAnchorKind, ListedCryptoRail } from '@/types';

export const metadata: Metadata = {
  title: 'Anchor directory',
  description:
    'Filterable directory of every surveyed anchor on the Stellar network, by tier, capabilities and status, plus the operators that issue assets on Stellar or run crypto-only rails.',
};

type CapFilter = 'sep6' | 'sep24' | 'sep31' | 'sep38' | 'sep10';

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
  const rows = allRows.filter((row) => {
    if (currentTier && row.tier !== currentTier) return false;
    if (currentCap && !row.seps?.[currentCap]) return false;
    if (currentStatus && directoryStatus(row.registeredAnchorId) !== currentStatus) return false;
    return true;
  });

  return (
    <div className="mx-auto max-w-5xl px-4 py-12 sm:py-16">
      <header>
        <h1 className="type-title">Anchor directory</h1>
        <p className="text-secondary-text measure mt-4 text-base">
          Routable anchors maintain live withdrawal rails, health-only anchors advertise transfer
          SEPs without a proven withdraw rail, and listed anchors are reachable issuer-only or
          unconfirmed.
        </p>
        {census.generatedAt && (
          <p className="text-fg-muted font-mono text-xs tracking-wide mt-2">
            Generated: <time dateTime={census.generatedAt}>{census.generatedAt}</time>
          </p>
        )}

        <div className="mt-8 flex flex-wrap gap-2" role="group" aria-label="Filter anchors by tier">
          {TIER_FILTERS.map((filter) => {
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
          <table className="w-full min-w-[52rem] text-sm" aria-label="Anchor directory">
            <caption className="sr-only">Anchor directory</caption>
            <thead>
              <tr className="text-fg-muted border-border border-b font-mono text-xs tracking-wide">
                <th scope="col" className="py-3 pr-4 text-left font-medium">
                  Domain
                </th>
                <th scope="col" className="py-3 pr-4 text-left font-medium">
                  Tier
                </th>
                <th scope="col" className="py-3 pr-4 text-left font-medium">
                  Status
                </th>
                <th scope="col" className="py-3 pr-4 text-left font-medium">
                  SEPs
                </th>
                <th scope="col" className="py-3 pr-4 text-left font-medium">
                  Withdraw assets
                </th>
                <th scope="col" className="py-3 pr-4 text-left font-medium">
                  Receive (SEP-31)
                </th>
                <th scope="col" className="py-3 pr-4 text-left font-medium">
                  Sources
                </th>
                <th scope="col" className="py-3 text-left font-medium">
                  Registered
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const status = directoryStatus(row.registeredAnchorId);
                const statusBadge = STATUS_BADGE[status];
                return (
                  <tr
                    key={row.domain}
                    className="border-border hover:bg-bg-subtle border-b transition-colors duration-100 ease-out"
                  >
                    <td className="py-4 pr-4">
                      <a
                        href={`https://${row.domain}/.well-known/stellar.toml`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary-text hover:text-accent font-medium underline underline-offset-4"
                      >
                        {row.domain}
                      </a>
                    </td>
                    <td className="py-4 pr-4">
                      <div className="flex flex-wrap items-center gap-1">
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
                    <td className="py-4 pr-4">
                      <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
                    </td>
                    <td className="py-4 pr-4">
                      <div className="flex flex-wrap gap-1">
                        {SEP_BADGES.map(({ key, label }) =>
                          row.seps?.[key] ? (
                            <Badge key={key} variant="info">
                              {label}
                            </Badge>
                          ) : null
                        )}
                      </div>
                    </td>
                    <td className="text-secondary-text py-4 pr-4 font-mono text-xs">
                      {row.withdrawAssets?.length > 0 ? row.withdrawAssets.join(', ') : '—'}
                    </td>
                    <td className="text-secondary-text py-4 pr-4 font-mono text-xs">
                      {row.receiveAssets?.length > 0 ? row.receiveAssets.join(', ') : '—'}
                    </td>
                    <td className="text-fg-muted py-4 pr-4 font-mono text-xs">
                      {row.sources?.length > 0 ? row.sources.join(', ') : '—'}
                    </td>
                    <td className="py-4">
                      {row.registeredAnchorId ? (
                        <Link
                          href={`/anchors/${row.registeredAnchorId}`}
                          className="text-secondary-text hover:text-primary-text underline underline-offset-4 font-mono text-xs"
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
            <table className="w-full min-w-[52rem] text-sm" aria-label="Listed operators">
              <caption className="sr-only">Listed operators</caption>
              <thead>
                <tr className="text-fg-muted border-border border-b font-mono text-xs tracking-wide">
                  <th scope="col" className="py-3 pr-4 text-left font-medium">
                    Operator
                  </th>
                  <th scope="col" className="py-3 pr-4 text-left font-medium">
                    Kind
                  </th>
                  <th scope="col" className="py-3 pr-4 text-left font-medium">
                    Domains
                  </th>
                  <th scope="col" className="py-3 pr-4 text-left font-medium">
                    Assets
                  </th>
                  <th scope="col" className="py-3 pr-4 text-left font-medium">
                    Rails
                  </th>
                  <th scope="col" className="py-3 text-left font-medium">
                    Registered
                  </th>
                </tr>
              </thead>
              <tbody>
                {listedRows.map((entry) => {
                  const codes = entry.assets.map((asset) => asset.code);
                  const extra = codes.length - ASSET_CODES_SHOWN;

                  return (
                    <tr
                      key={entry.id}
                      className="border-border hover:bg-bg-subtle border-b align-top transition-colors duration-100 ease-out"
                    >
                      <td className="py-4 pr-4">
                        {entry.orgUrl ? (
                          <a
                            href={entry.orgUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary-text hover:text-accent font-medium underline underline-offset-4"
                          >
                            {entry.name}
                          </a>
                        ) : (
                          <span className="text-primary-text font-medium">{entry.name}</span>
                        )}
                      </td>
                      <td className="py-4 pr-4">
                        <Badge>{KIND_LABELS[entry.kind]}</Badge>
                      </td>
                      <td className="py-4 pr-4">
                        <ul className="space-y-1">
                          {entry.domains.map((domain) => (
                            <li key={domain}>
                              <a
                                href={`https://${domain}/.well-known/stellar.toml`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-secondary-text hover:text-accent font-mono text-xs underline underline-offset-4"
                              >
                                {domain}
                              </a>
                            </li>
                          ))}
                        </ul>
                      </td>
                      <td className="text-secondary-text py-4 pr-4 font-mono text-xs">
                        <span className="text-primary-text tabular-nums">{codes.length}</span>{' '}
                        {codes.slice(0, ASSET_CODES_SHOWN).join(', ')}
                        {extra > 0 && <span className="text-fg-muted"> +{extra} more</span>}
                      </td>
                      <td className="text-secondary-text py-4 pr-4 font-mono text-xs">
                        {entry.kind === 'crypto-rails' && (entry.cryptoRails?.length ?? 0) > 0 ? (
                          <ul className="space-y-1">
                            {entry.cryptoRails!.map((rail) => (
                              <li key={`${rail.sep}-${rail.transferServer}`}>
                                {describeRail(rail)}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-4">
                        {entry.registeredAnchorId ? (
                          <Link
                            href={`/anchors/${entry.registeredAnchorId}`}
                            className="text-secondary-text hover:text-primary-text font-mono text-xs underline underline-offset-4"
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
    </div>
  );
}
