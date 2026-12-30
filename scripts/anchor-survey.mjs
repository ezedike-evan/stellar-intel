#!/usr/bin/env node
// Anchor fleet survey — reproducible classification of Stellar anchors by SEP support.
//
// Builds a candidate domain set from EVERY source (the registry in
// constants/anchors.ts, the full stellar.expert directory, top stellar.expert
// asset home domains, the SDF Anchor Directory and the home domain of every asset
// on Horizon with enough holders), fetches each domain's `stellar.toml`, and
// classifies it by the same keys the runtime uses in lib/stellar/server-rates.ts:
//
//   TRANSFER_SERVER          -> SEP-6  (programmatic deposit/withdraw)
//   TRANSFER_SERVER_SEP0024  -> SEP-24 (interactive hosted deposit/withdraw)
//   ANCHOR_QUOTE_SERVER      -> SEP-38 (firm-quote RFQ)
//   DIRECT_PAYMENT_SERVER    -> SEP-31 (cross-border payments)
//
// This script produces the anchor fleet survey snapshot.
// Re-run it to refresh the snapshot and surface anchors that have since come online.
//
// Usage:
//   node scripts/anchor-survey.mjs            # human summary
//   node scripts/anchor-survey.mjs --json     # machine-readable JSON
//   node scripts/anchor-survey.mjs --json > anchors.json
//   node scripts/anchor-survey.mjs --recheck  # Markdown tables for docs/ANCHOR_FLEET_RECHECK.md
//   node scripts/anchor-survey.mjs --sources registry,sdf-anchor-directory
//                                             # limit candidate sources (default: all)
//   node scripts/anchor-survey.mjs --concurrency 8   # parallel lookups (default 12, clamped 1-32)
//   ANCHOR_SURVEY_CONCURRENCY=8 node scripts/anchor-survey.mjs   # same, via env (flag wins)
//   ANCHOR_SURVEY_IPV4_FALLBACK=0 node scripts/anchor-survey.mjs  # disable the IPv4 retry (below)
//
// Notes / caveats (see also the anchor documentation):
//   - A connection that fails the way a broken IPv6 route does (connect timeout,
//     ENETUNREACH, ...) is retried once over IPv4 (scripts/lib/survey-fetch.mjs), so
//     a machine without IPv6 does not report working anchors as unreachable. The
//     retry can add up to 12 s to a lookup; the `--json` totals and the summary say
//     how many fetches needed it. ANCHOR_SURVEY_IPV4_FALLBACK=0 turns it off.
//   - The directory is NOT comprehensive (Stellar is permissionless). It also
//     lists anchors by their issuer/home domain, which is often distinct from the
//     service subdomain that actually hosts SEP endpoints (e.g. MoneyGram is listed
//     as `mgusd.moneygram.com` — issuer-only — while the live SEP-24 service runs
//     at `stellar.moneygram.com`). Treat the transfer-capable count as a FLOOR.
//   - "Transfer-capable" != "fiat off-ramp we care about": some hits are crypto
//     anchors or DEX gateways with no fiat corridor.

import { readFileSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fetchDirectoryAll } from './lib/directory.mjs';
import { fetchTopAssetDomains } from './lib/asset-seeds.mjs';
import { fetchSdfAnchorDirectoryDomains } from './lib/sdf-directory.mjs';
import { fetchHorizonAssetDomains } from './lib/discover-horizon.mjs';
import {
  HOSTNAME_RE,
  parseAnchors,
  parseCurrencies,
  parseCurrencyDetails,
} from './validate-anchors.mjs';
import { misconfiguredEndpointReason } from './lib/endpoint-sanity.mjs';
import { KNOWN_IMPERSONATORS, isImpersonation, lookalikeOf } from './lib/impersonation.mjs';
import {
  extractAnchorsArray,
  parseAnchors as parseRegistryAnchors,
  ANCHORS_PATH,
} from './check-registry.mjs';
import { readListedAnchors, readListedDomains } from './lib/listed-seeds.mjs';
import { ipv4FallbackStats, surveyFetch } from './lib/survey-fetch.mjs';

// Kept as the JSON `source` field for older readers that expect one source URL.
const DIRECTORY_URL = 'https://api.stellar.expert/explorer/public/directory?limit=200';
// File URL under plain Node; module runners like Vitest serve modules over
// http://, so fall back to the repo root (every caller runs from there).
const REGISTRY_URL = new URL('../constants/anchors.ts', import.meta.url);
const REGISTRY_PATH =
  REGISTRY_URL.protocol === 'file:'
    ? fileURLToPath(REGISTRY_URL)
    : resolve(process.cwd(), 'constants/anchors.ts');
const PER_ANCHOR_TIMEOUT_MS = 12_000;
// The system resolver starts failing above ~12 concurrent lookups (2026-09-23
// census), which shows up as false "DNS does not resolve" rows.
const DEFAULT_CONCURRENCY = 12;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 32;
// Wait before the single retry when DNS itself failed, so a resolver hiccup can clear.
const DNS_RETRY_DELAY_MS = 1000;
const DNS_RETRY_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN']);

/**
 * Reads the value that follows a `--flag` in argv, or returns null when the flag
 * is absent. `--flag value` and `--flag=value` are both accepted.
 * @param {string} flag
 * @param {string[]} argv
 * @returns {string | null}
 */
function flagValue(flag, argv = process.argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag) return argv[i + 1] ?? null;
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return null;
}

/**
 * Resolve the lookup concurrency: `--concurrency N` (or `--concurrency=N`),
 * else `ANCHOR_SURVEY_CONCURRENCY`, else 12; unparseable values fall through to
 * the next source; the result is clamped to 1-32.
 *
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 */
export function parseConcurrency(argv = [], env = {}) {
  const parse = (raw) => {
    if (raw == null || String(raw).trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  };

  let fromFlag = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--concurrency') {
      fromFlag = parse(argv[i + 1]);
    } else if (argv[i].startsWith('--concurrency=')) {
      fromFlag = parse(argv[i].slice('--concurrency='.length));
    }
  }

  const value = fromFlag ?? parse(env.ANCHOR_SURVEY_CONCURRENCY) ?? DEFAULT_CONCURRENCY;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, value));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --census <path>: a committed roster of anchor domains that outlives any single
// directory response. Domains listed there are surveyed alongside the live
// directory pull, and the file is rewritten with the union so a domain the
// directory later drops is not lost from the fleet's memory (#1323).
const censusPath = flagValue('--census');

// --census-out <path>: write the tiered anchor census (one row per surveyed
// domain, see buildCensus) that GET /api/v1/anchors/census serves (#1322).
// Distinct from --census, which is only the persistent domain roster.
const censusOutPath = flagValue('--census-out');

const TIER_ORDER = { routable: 0, 'health-only': 1, listed: 2 };

/**
 * Build the committed anchor census — one row per non-excluded survey result
 * (tiered by tierOf), sorted by tier then domain — from the full survey `results` array and the
 * registered anchors from constants/anchors.ts. Pure: takes whatever shape
 * `results` rows already carry (asset lists, sources) rather than fetching
 * anything itself, so it is trivially unit-testable against fixtures.
 *
 * @param {Array<Record<string, unknown>>} results
 * @param {Array<{ id: string; homeDomain?: string; serviceDomain?: string }>} registryAnchors
 * @param {string | null} generatedAt
 * @param {Array<{ id: string; kind: string; domains?: string[] }>} [listedAnchors]
 */
export function buildCensus(results, registryAnchors, generatedAt, listedAnchors = []) {
  const registryByDomain = new Map();
  for (const anchor of registryAnchors ?? []) {
    for (const domain of [anchor.homeDomain, anchor.serviceDomain]) {
      if (domain) registryByDomain.set(domain.toLowerCase(), anchor.id);
    }
  }

  const listedByDomain = new Map();
  for (const entry of listedAnchors ?? []) {
    for (const d of entry.domains ?? []) {
      if (d) {
        listedByDomain.set(String(d).toLowerCase(), {
          id: entry.id,
          kind: entry.kind,
        });
      }
    }
  }

  const counts = { routable: 0, healthOnly: 0, listed: 0, excluded: 0 };
  const rows = [];

  for (const result of results) {
    const tier = tierOf(result);
    if (tier === 'excluded') {
      counts.excluded += 1;
      continue;
    }
    if (tier === 'routable') counts.routable += 1;
    else if (tier === 'health-only') counts.healthOnly += 1;
    else counts.listed += 1;

    const domainLower = result.domain.toLowerCase();
    const listed = listedByDomain.get(domainLower);

    rows.push({
      domain: result.domain,
      tier,
      seps: {
        sep6: Boolean(result.sep6),
        sep24: Boolean(result.sep24),
        sep31: Boolean(result.sep31),
        sep38: Boolean(result.sep38),
        sep10: Boolean(result.sep10),
      },
      capabilities: result.capabilities ?? null,
      fiat: result.fiat ?? 'unknown',
      fiatAssets: result.fiatAssets ?? [],
      withdrawAssets: result.withdrawAssets ?? [],
      depositAssets: result.depositAssets ?? [],
      receiveAssets: result.receiveAssets ?? [],
      sources: result.sources ?? [],
      registeredAnchorId: registryByDomain.get(domainLower) ?? null,
      listedAnchorId: listed?.id ?? null,
      listedKind: listed?.kind ?? null,
      checkedAt: result.checkedAt ?? generatedAt,
    });
  }

  rows.sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || a.domain.localeCompare(b.domain));

  const sources = [...new Set(rows.flatMap((r) => r.sources))].sort();

  return { generatedAt, sources, counts, rows };
}

/**
 * The part of a census that is safe to serve: working anchors only. `listed`
 * rows are mostly unverified asset issuers, many of them scams, and publishing
 * them would read as an endorsement. Known impersonators are dropped too and
 * counted as excluded.
 */
export function publishedCensus(census) {
  const working = census.rows.filter((r) => r.tier !== 'listed');
  const rows = working.filter((r) => !KNOWN_IMPERSONATORS.has(r.domain.toLowerCase()));
  const count = (tier) => rows.filter((r) => r.tier === tier).length;
  return {
    generatedAt: census.generatedAt,
    sources: [...new Set(rows.flatMap((r) => r.sources))].sort(),
    counts: {
      routable: count('routable'),
      healthOnly: count('health-only'),
      listed: 0,
      excluded: census.counts.excluded + working.length - rows.length,
    },
    rows,
  };
}

// Notes carried into the recheck ledger for domains that map to a known anchor
// or are otherwise worth a second look. Keyed by directory domain.
const RECHECK_NOTES = {
  'cowrie.exchange': 'Listed anchor — home-domain probe only; SEP-24 service confirmed separately',
  'mgusd.moneygram.com': 'MoneyGram issuer domain; live service runs at stellar.moneygram.com',
  'mykobo.co': 'EUR off-ramp candidate (see #482)',
  'merge.lobstr.co': 'LOBSTR aggregator subdomain',
  'dead.apay.io': 'Legacy/retired subdomain',
  'old.repocoin.io': 'Legacy/retired subdomain',
  'old.sureremit.co': 'Legacy/retired subdomain',
};

/** Machine-readable kinds a failure reason is sorted into. */
export const FAILURE_KINDS = [
  'cert-expired',
  'cert-invalid',
  'timeout',
  'dns',
  'refused',
  'http-403',
  'http-404',
  'http-5xx',
  'http-other',
  'html-not-toml',
  'misconfigured',
  'other',
];

const KIND_BY_CODE = {
  CERT_HAS_EXPIRED: 'cert-expired',
  ERR_TLS_CERT_ALTNAME_INVALID: 'cert-invalid',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'cert-invalid',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'cert-invalid',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'cert-invalid',
  SELF_SIGNED_CERT_IN_CHAIN: 'cert-invalid',
  ENOTFOUND: 'dns',
  EAI_AGAIN: 'dns',
  UND_ERR_CONNECT_TIMEOUT: 'timeout',
  UND_ERR_HEADERS_TIMEOUT: 'timeout',
  ETIMEDOUT: 'timeout',
  ECONNREFUSED: 'refused',
  ECONNRESET: 'refused',
};

/**
 * Sort a survey failure reason (`HTTP 403`, `TypeError:ENOTFOUND`, ...) into one
 * of `FAILURE_KINDS`.
 *
 * @param {unknown} reason
 * @returns {string}
 */
export function failureKindOf(reason) {
  const text = String(reason ?? '');

  const status = /^HTTP (\d+)$/.exec(text)?.[1];
  if (status) {
    if (status === '403') return 'http-403';
    if (status === '404') return 'http-404';
    return /^5\d\d$/.test(status) ? 'http-5xx' : 'http-other';
  }
  if (text === 'HTML instead of TOML') return 'html-not-toml';
  if (
    text === 'HTML instead of JSON' ||
    text === 'invalid JSON' ||
    text.startsWith('placeholder endpoint:')
  ) {
    return 'misconfigured';
  }
  if (text === 'AbortError') return 'timeout';

  const code = /:([A-Z0-9_]+)$/.exec(text)?.[1];
  return (code && KIND_BY_CODE[code]) || 'other';
}

// Human-readable symptom for an "unconfirmed" domain's failure reason.
export function symptom(reason) {
  return (
    {
      'HTTP 400': 'HTTP 400 (bad request)',
      'HTTP 403': 'HTTP 403 (forbidden)',
      'HTTP 404': 'HTTP 404 (no toml)',
      'HTTP 521': 'HTTP 521 (origin down)',
      'TypeError:ENOTFOUND': 'DNS does not resolve',
      'TypeError:ECONNREFUSED': 'connection refused',
      'TypeError:ERR_TLS_CERT_ALTNAME_INVALID': 'TLS cert name mismatch',
      'TypeError:UNABLE_TO_GET_ISSUER_CERT_LOCALLY': 'TLS chain incomplete',
      AbortError: 'timed out mid-response',
    }[reason] ?? reason
  );
}

/**
 * Render the unreachable/unconfirmed Markdown tables for the fleet-recheck
 * ledger. "Unreachable" is the connection-timeout set (no TLS handshake);
 * everything else answered in some form but served no usable toml.
 */
export function renderRecheck(dead, date) {
  const unreachable = dead
    .filter((d) => d.reason === 'TypeError:UND_ERR_CONNECT_TIMEOUT')
    .map((d) => d.domain)
    .sort();
  const unconfirmed = dead
    .filter((d) => d.reason !== 'TypeError:UND_ERR_CONNECT_TIMEOUT')
    .sort((a, b) => a.domain.localeCompare(b.domain));
  const note = (domain) => RECHECK_NOTES[domain] ?? '';

  const lines = [];
  lines.push(`<!-- generated by: node scripts/anchor-survey.mjs --recheck on ${date} -->`);
  lines.push(`## Unreachable (${unreachable.length})`, '');
  lines.push('| # | Domain | First seen | Last checked | Notes |');
  lines.push('|--:|---|---|---|---|');
  unreachable.forEach((domain, i) => {
    lines.push(`| ${i + 1} | \`${domain}\` | ${date} | ${date} | ${note(domain)} |`);
  });
  lines.push('', `## Unconfirmed (${unconfirmed.length})`, '');
  lines.push('| # | Domain | Symptom | Last checked | Notes |');
  lines.push('|--:|---|---|---|---|');
  unconfirmed.forEach((d, i) => {
    lines.push(
      `| ${i + 1} | \`${d.domain}\` | ${symptom(d.reason)} | ${date} | ${note(d.domain)} |`
    );
  });
  return lines.join('\n');
}

/**
 * Classify a single survey result into one of four fleet tiers (#1319):
 *
 *   - `excluded`    — flagged as `'impersonation'` or `'lookalike'`
 *                     (`result.excluded` set); never a candidate for anything.
 *   - `routable`    — a live withdraw rail: SEP-6 or SEP-24 whose `/info` probe
 *                     returned `ok` with at least one asset code in `withdraw`
 *                     or `withdrawExchange`. Whether that rail is fiat or crypto
 *                     is judged later, at onboarding.
 *   - `health-only` — a reachable toml that advertises SEP-6, SEP-24 or SEP-31
 *                     but is not routable: the rail `/info` failed, only SEP-31
 *                     is offered, or no withdraw asset is enabled.
 *   - `listed`      — everything else: a reachable issuer-only toml, a toml whose
 *                     every advertised transfer rail is misconfigured, or an
 *                     unreachable domain.
 *
 * The `rails` shape (per-rail `/info` results with `withdraw` / `withdrawExchange`
 * asset lists) is produced by the multi-source probe. When it is absent — a
 * toml-only result — no rail can be proven routable, so an advertised transfer
 * SEP lands in `health-only` until a probe confirms a live withdraw asset.
 *
 * @param {Record<string, unknown>} result
 * @returns {'excluded' | 'routable' | 'health-only' | 'listed'}
 */
export function tierOf(result) {
  if (result.excluded) return 'excluded';

  const rails = /** @type {Record<string, any>} */ (result.rails ?? {});
  const railRoutable = (rail) =>
    Boolean(
      rail &&
      rail.ok === true &&
      ((rail.withdraw && rail.withdraw.length > 0) ||
        (rail.withdrawExchange && rail.withdrawExchange.length > 0))
    );
  if (railRoutable(rails.sep6) || railRoutable(rails.sep24)) return 'routable';

  if (!result.reachable) return 'listed';

  const advertised = ['sep6', 'sep24', 'sep31'].filter((key) => result[key] || rails[key]);
  // An endpoint that was never filled in cannot work, so there is nothing to
  // watch. An unprobed rail has no failureKind and keeps the toml health-only.
  const usable = advertised.filter((key) => rails[key]?.failureKind !== 'misconfigured');
  return usable.length > 0 ? 'health-only' : 'listed';
}

/**
 * Read the domain roster from a census file. Missing file → empty roster (the
 * first run seeds it); malformed file → empty roster with a warning, so a bad
 * commit never aborts the survey.
 * @param {string} path
 * @returns {Promise<string[]>}
 */
async function readCensus(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.domains) ? parsed.domains : [];
  } catch {
    console.warn(`[anchor-survey] census file ${path} is not valid JSON; ignoring it`);
    return [];
  }
}

/**
 * Rewrite the census file with the sorted union of every domain surveyed this
 * run, so the roster only ever grows and the fleet keeps a memory of domains the
 * live directory later drops.
 * @param {string} path
 * @param {string[]} domains
 */
async function writeCensus(path, domains) {
  const body = {
    $comment:
      'Persistent roster of anchor domains surveyed by scripts/anchor-survey.mjs (--census). ' +
      'The union of this list and the live stellar.expert directory is surveyed each run, and ' +
      'this file is rewritten with the union so a domain the directory later drops is not lost.',
    updatedAt: new Date().toISOString(),
    domains: [...new Set(domains)].sort(),
  };
  await writeFile(path, `${JSON.stringify(body, null, 2)}\n`);
}

/** Every candidate source, in the order they are consulted. */
export const SURVEY_SOURCES = [
  'registry',
  'listed',
  'stellar.expert-directory',
  'stellar.expert-assets',
  'sdf-anchor-directory',
  'horizon-assets',
];

// Sources that hit the network. When every selected remote source fails the
// survey has no external data left and exits 1; `registry` and `listed` are local files.
const REMOTE_SOURCES = new Set([
  'stellar.expert-directory',
  'stellar.expert-assets',
  'sdf-anchor-directory',
  'horizon-assets',
]);

/**
 * Every registered anchor's home and service domains from constants/anchors.ts.
 * `parseAnchors` returns `domain = serviceDomain || homeDomain`, so both raw
 * hosts are read off the same block.
 */
async function fetchRegistryDomains() {
  const source = await readFile(REGISTRY_PATH, 'utf8');
  const rows = [];
  for (const anchor of parseAnchors(source)) {
    for (const raw of [anchor.homeDomain, anchor.serviceDomain]) {
      if (raw) rows.push({ domain: raw, sources: ['registry'] });
    }
  }
  return rows;
}

const SOURCE_FETCHERS = {
  registry: fetchRegistryDomains,
  // The hand-curated listed operators (constants/listed-anchors/*.json), so the
  // monthly re-crawl re-probes their domains and a dead toml or a new transfer
  // rail shows up in the diff.
  listed: async () => readListedDomains(),
  'stellar.expert-directory': async () =>
    (await fetchDirectoryAll()).map((row) => ({
      domain: row.domain,
      sources: ['stellar.expert-directory'],
    })),
  'stellar.expert-assets': () => fetchTopAssetDomains(),
  'sdf-anchor-directory': () => fetchSdfAnchorDirectoryDomains(),
  'horizon-assets': () => fetchHorizonAssetDomains(),
};

/**
 * Build the merged survey candidate set from the requested sources.
 *
 * Domains are lower-cased, validated against the registry validator's
 * `HOSTNAME_RE` (so `localhost`, bare IPs and the like are dropped) and merged
 * by domain, unioning `sources`. A source that throws is warned about and
 * skipped; if every selected REMOTE source fails this throws, so `main` exits 1.
 *
 * @param {{ sources?: string[] | string }} [opts] limits which of
 *   `SURVEY_SOURCES` run (default: all). Unknown names are warned about and
 *   ignored; an empty selection throws.
 * @returns {Promise<{
 *   candidates: { domain: string, sources: string[] }[],
 *   sources: string[],
 *   failed: string[],
 * }>} `sources` are the ones that succeeded, `failed` the ones that threw.
 */
export async function collectCandidates({ sources } = {}) {
  const requested =
    sources == null
      ? [...SURVEY_SOURCES]
      : (typeof sources === 'string' ? sources.split(',') : sources)
          .map((name) => name.trim())
          .filter(Boolean);
  const unknown = requested.filter((name) => !SURVEY_SOURCES.includes(name));
  if (unknown.length > 0) {
    console.warn(`collectCandidates: unknown source(s) ignored: ${unknown.join(', ')}`);
  }
  const selected = SURVEY_SOURCES.filter((name) => requested.includes(name));
  if (selected.length === 0) {
    throw new Error(
      `collectCandidates: no valid sources selected (known: ${SURVEY_SOURCES.join(', ')})`
    );
  }

  const used = [];
  const failed = [];
  /** @type {Map<string, Set<string>>} */
  const byDomain = new Map();

  for (const name of selected) {
    let rows;
    try {
      rows = await SOURCE_FETCHERS[name]();
    } catch (err) {
      console.warn(`collectCandidates: source ${name} failed: ${err?.message ?? err}`);
      failed.push(name);
      continue;
    }
    used.push(name);

    for (const row of rows ?? []) {
      if (!row?.domain) continue;
      const domain = row.domain.toLowerCase();
      if (!HOSTNAME_RE.test(domain)) continue;
      let entry = byDomain.get(domain);
      if (!entry) {
        entry = new Set();
        byDomain.set(domain, entry);
      }
      entry.add(name);
      for (const extra of row.sources ?? []) {
        if (extra && extra !== name) entry.add(extra);
      }
    }
  }

  const remoteSelected = selected.filter((name) => REMOTE_SOURCES.has(name));
  if (remoteSelected.length > 0 && remoteSelected.every((name) => failed.includes(name))) {
    throw new Error(`all remote candidate sources failed: ${remoteSelected.join(', ')}`);
  }

  const candidates = [...byDomain.entries()]
    .map(([domain, set]) => ({ domain, sources: [...set] }))
    .sort((a, b) => a.domain.localeCompare(b.domain));
  return { candidates, sources: used, failed };
}

/** Single fetch attempt; throws on network/TLS failure, returns null on non-200. */
async function attempt(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PER_ANCHOR_TIMEOUT_MS);
  try {
    const res = await surveyFetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'stellar-intel-anchor-survey/1.0' },
    });
    if (!res.ok) return { status: res.status, toml: null };
    return { status: res.status, toml: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch a rail's `/info` JSON; same timeout/User-Agent as the TOML probe. */
async function fetchInfoJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PER_ANCHOR_TIMEOUT_MS);
  try {
    const res = await surveyFetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'stellar-intel-anchor-survey/1.0' },
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    // Some anchors serve HTML or truncated bodies on /info; record it as a
    // failure rather than crashing the survey.
    const text = await res.text();
    const contentType = res.headers?.get?.('content-type') ?? '';
    if (/text\/html/i.test(contentType) || /^\s*<(!doctype|html)/i.test(text)) {
      return { ok: false, error: 'HTML instead of JSON' };
    }
    try {
      return { ok: true, json: JSON.parse(text) };
    } catch {
      return { ok: false, error: 'invalid JSON' };
    }
  } catch (err) {
    return {
      ok: false,
      error: `${err?.name ?? 'Error'}${err?.cause?.code ? `:${err.cause.code}` : ''}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

const TOML_ENDPOINT_KEYS = {
  sep6: 'TRANSFER_SERVER',
  sep24: 'TRANSFER_SERVER_SEP0024',
  sep31: 'DIRECT_PAYMENT_SERVER',
  sep38: 'ANCHOR_QUOTE_SERVER',
  sep10: 'WEB_AUTH_ENDPOINT',
  sep12: 'KYC_SERVER',
  sep45: 'WEB_AUTH_FOR_CONTRACTS_ENDPOINT',
};

export const CAPABILITY_KEYS = ['sep6', 'sep10', 'sep12', 'sep24', 'sep31', 'sep38', 'sep45'];

/** True when the toml sets `key` at the start of a line, with any value. */
function tomlHasKey(toml, key) {
  return new RegExp(`^\\s*${key}\\s*=`, 'im').test(toml);
}

/**
 * Which protocols a raw stellar.toml advertises.
 *
 * @param {string} toml
 * @returns {{ sep6: boolean, sep10: boolean, sep12: boolean, sep24: boolean,
 *   sep31: boolean, sep38: boolean, sep45: boolean }}
 */
export function capabilitiesOf(toml) {
  const text = typeof toml === 'string' ? toml : '';
  return Object.fromEntries(
    CAPABILITY_KEYS.map((sep) => [sep, tomlHasKey(text, TOML_ENDPOINT_KEYS[sep])])
  );
}

/**
 * Pull SEP endpoint URLs out of a raw stellar.toml without a full TOML parse.
 * Line-anchored, quoted values only; only `https://` URLs are returned,
 * everything else is null (plain http, relative paths, missing keys).
 *
 * @param {string} toml
 * @returns {{ sep6: string | null, sep24: string | null, sep31: string | null,
 *   sep38: string | null, sep10: string | null, sep12: string | null,
 *   sep45: string | null }}
 */
export function parseTomlEndpoints(toml) {
  const out = {
    sep6: null,
    sep24: null,
    sep31: null,
    sep38: null,
    sep10: null,
    sep12: null,
    sep45: null,
  };
  if (typeof toml !== 'string') return out;
  for (const [field, key] of Object.entries(TOML_ENDPOINT_KEYS)) {
    const match = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, 'im').exec(toml);
    const value = match?.[1]?.trim() ?? null;
    out[field] = value && value.startsWith('https://') ? value : null;
  }
  return out;
}

/** Currencies an anchor offers today: `status` omitted or `live`. */
function liveCurrencies(details) {
  return details.filter((c) => c.status === null || c.status.toLowerCase() === 'live');
}

/**
 * Label a domain by what backs its live currencies.
 *
 * @param {Array<{ status: string | null, anchorAssetType: string | null }>} details
 * @returns {'fiat' | 'crypto-only' | 'unknown'}
 */
export function fiatClassOf(details) {
  const types = liveCurrencies(details)
    .map((c) => c.anchorAssetType)
    .filter(Boolean);
  if (types.includes('fiat')) return 'fiat';
  return types.length > 0 && types.every((t) => t === 'crypto') ? 'crypto-only' : 'unknown';
}

/** What the fiat currencies are pegged to, sorted and unique. */
function fiatAssetsOf(details) {
  const assets = liveCurrencies(details)
    .filter((c) => c.anchorAssetType === 'fiat')
    .map((c) => c.anchorAsset ?? c.code);
  return [...new Set(assets)].sort();
}

/** Codes whose entry has `enabled === true` (SEP-6/SEP-24 `/info` asset maps). */
function enabledCodes(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return [];
  return Object.entries(node)
    .filter(([, entry]) => entry?.enabled === true)
    .map(([code]) => code);
}

/**
 * Summarize a SEP-6/SEP-24 `GET /info` payload (port of the research probe):
 * enabled deposit/withdraw codes, enabled exchange codes, and per-code
 * withdraw `types` (e.g. `bank_account`) for withdraw entries that carry a
 * `types` object.
 *
 * @param {any} json
 * @returns {{ deposit: string[], withdraw: string[], depositExchange: string[],
 *   withdrawExchange: string[], withdrawTypes: Record<string, string[]> }}
 */
export function summarizeTransferInfo(json) {
  const src = json && typeof json === 'object' ? json : {};
  const withdrawNode = src.withdraw && typeof src.withdraw === 'object' ? src.withdraw : {};
  /** @type {Record<string, string[]>} */
  const withdrawTypes = {};
  for (const [code, entry] of Object.entries(withdrawNode)) {
    if (
      entry &&
      typeof entry === 'object' &&
      entry.types &&
      typeof entry.types === 'object' &&
      !Array.isArray(entry.types)
    ) {
      withdrawTypes[code] = Object.keys(entry.types).sort();
    }
  }
  return {
    deposit: enabledCodes(src.deposit),
    withdraw: enabledCodes(src.withdraw),
    depositExchange: enabledCodes(src['deposit-exchange']),
    withdrawExchange: enabledCodes(src['withdraw-exchange']),
    withdrawTypes,
  };
}

/**
 * Summarize a SEP-31 `GET /info` payload: receive codes whose entry is not
 * explicitly disabled (`enabled !== false`, so a missing flag still counts).
 *
 * @param {any} json
 * @returns {{ receive: string[] }}
 */
export function summarizeSep31Info(json) {
  const node = json?.receive && typeof json.receive === 'object' ? json.receive : {};
  const receive = Object.entries(node)
    .filter(([, entry]) => entry?.enabled !== false)
    .map(([code]) => code);
  return { receive };
}

/**
 * Summarize a SEP-38 `GET /info` payload: the advertised asset strings.
 *
 * @param {any} json
 * @returns {{ assets: string[] }}
 */
export function summarizeSep38Info(json) {
  const assets = Array.isArray(json?.assets)
    ? json.assets.map((entry) => entry?.asset).filter((asset) => typeof asset === 'string')
    : [];
  return { assets };
}

// Fixed, well-formed Stellar public key used only as the `account` query
// parameter for SEP-10 liveness probes. It is unfunded, holds nothing, and its
// secret was never stored: nothing is ever signed with it.
export const PROBE_ACCOUNT = 'GBGE3HRVH4LGSNZXVLEBITOCQZFWHCGRUM2DY6GHZCHQQEXLCOFP2BWD';

// SEP-10 liveness must mirror how wallets call the endpoint: always with
// `?account=`. MoneyGram's https://stellar.moneygram.com/stellaradapterservice/auth
// answers a bare GET with HTTP 500 but a GET with `?account=` with HTTP 400
// (census 2026-09-23), so a bare probe would mark the busiest anchor on the
// network as down. Any status < 500 means the service is up.
export async function checkSep10Liveness(url, { fetchImpl = surveyFetch } = {}) {
  const probeUrl = `${url}${url.includes('?') ? '&' : '?'}account=${PROBE_ACCOUNT}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PER_ANCHOR_TIMEOUT_MS);
  try {
    const res = await fetchImpl(probeUrl, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'stellar-intel-anchor-survey/1.0' },
    });
    return { url, status: res.status, alive: res.status < 500 };
  } catch (err) {
    const error = `${err?.name ?? 'Error'}${err?.cause?.code ? `:${err.cause.code}` : ''}`;
    return { url, status: null, alive: false, error };
  } finally {
    clearTimeout(timer);
  }
}

/** The rails whose `/info` is probed, with the summary each payload gets. */
const RAIL_SUMMARIES = {
  sep6: summarizeTransferInfo,
  sep24: summarizeTransferInfo,
  sep31: summarizeSep31Info,
  sep38: summarizeSep38Info,
};

/** Failure fields for an endpoint that must not be requested, or null when it is fine. */
function placeholderFailure(url) {
  const why = misconfiguredEndpointReason(url);
  if (!why) return null;
  const error = `placeholder endpoint: ${why}`;
  return { error, failureKind: failureKindOf(error) };
}

/** Probe one rail's `/info`, without requesting a placeholder endpoint. */
async function probeRailInfo(url, summarize) {
  const placeholder = placeholderFailure(url);
  if (placeholder) return { url, ok: false, ...placeholder };

  const info = await fetchInfoJson(`${url.replace(/\/$/, '')}/info`);
  return info.ok
    ? { url, ok: true, ...summarize(info.json) }
    : { url, ok: false, error: info.error, failureKind: failureKindOf(info.error) };
}

/**
 * Count failed rails by kind (zeros included) and list the domains with a
 * misconfigured rail or SEP-10 endpoint.
 *
 * @param {Array<Record<string, any>>} results
 * @returns {{ railFailureKinds: Record<string, number>, misconfiguredDomains: string[] }}
 */
export function summarizeRailFailures(results) {
  const railFailureKinds = Object.fromEntries(FAILURE_KINDS.map((kind) => [kind, 0]));
  const misconfigured = new Set();
  for (const { domain, rails, sep10 } of results) {
    for (const rail of Object.values(rails ?? {})) {
      if (rail.ok) continue;
      railFailureKinds[rail.failureKind] += 1;
      if (rail.failureKind === 'misconfigured') misconfigured.add(domain);
    }
    if (sep10?.failureKind === 'misconfigured') misconfigured.add(domain);
  }
  return { railFailureKinds, misconfiguredDomains: [...misconfigured].sort() };
}

/**
 * Fetch + classify a single domain's stellar.toml. Retries once.
 *
 * On a reachable TOML the SEP endpoint URLs are parsed out and each present
 * rail's `/info` is fetched (same timeout/User-Agent): `rails.sep6`/`sep24`
 * carry the SEP-6/SEP-24 transfer summary, `sep31` the SEP-31 receive map,
 * `sep38` the SEP-38 asset list. Each rail is `{ url, ok: true, …summary }`
 * or `{ url, ok: false, error, failureKind }`. `currencies` is the parsed
 * [[CURRENCIES]]. Placeholder endpoints (scripts/lib/endpoint-sanity.mjs) are
 * recorded as misconfigured and never requested.
 *
 * A domain whose registrable name copies a known financial brand on a
 * look-alike suffix (see `lookalikeOf` in scripts/lib/impersonation.mjs) is
 * flagged `excluded: 'lookalike'` before any request is made, with an
 * `excludedReason`. A reachable toml whose rails point at another institution's
 * hosts (see `isImpersonation` in scripts/lib/impersonation.mjs) is flagged
 * `excluded: 'impersonation'` with an `excludedReason` and never counts as
 * transfer-capable.
 *
 * NOTE: Node's `fetch` (undici) verifies TLS and uses the runtime CA store, so a
 * domain with an expired/mismatched cert — or a runtime missing CA certs — fails
 * with TypeError ("fetch failed") even though `curl` (or a browser) might succeed.
 * `err.cause?.code` is captured so cross-environment drift is debuggable. The
 * authoritative reachable/transfer-capable split is the documented curl crawl; a
 * strict cert-verifying client legitimately sees fewer.
 */
export async function classify(domain) {
  const lookalike = lookalikeOf(domain);
  if (lookalike) {
    const { brand, suffix, registrable } = lookalike;
    return {
      domain,
      reachable: false,
      excluded: 'lookalike',
      excludedReason: `${registrable} copies the ${brand} name on the ${suffix} look-alike suffix`,
    };
  }

  const url = `https://${domain}/.well-known/stellar.toml`;
  let last;
  for (let i = 0; i < 2; i++) {
    try {
      const { status, toml } = await attempt(url);
      if (toml == null) return { domain, reachable: false, reason: `HTTP ${status}` };
      const has = (key) => tomlHasKey(toml, key);
      const endpoints = parseTomlEndpoints(toml);
      const details = parseCurrencyDetails(toml);
      const result = {
        domain,
        reachable: true,
        sep6: has('TRANSFER_SERVER'),
        sep24: has('TRANSFER_SERVER_SEP0024'),
        sep38: has('ANCHOR_QUOTE_SERVER'),
        sep31: has('DIRECT_PAYMENT_SERVER'),
        currencies: parseCurrencies(toml),
        fiat: fiatClassOf(details),
        fiatAssets: fiatAssetsOf(details),
        capabilities: capabilitiesOf(toml),
        rails: {},
      };
      if (isImpersonation(domain, Object.values(endpoints))) {
        result.excluded = 'impersonation';
        result.excludedReason = "SEP endpoints point at another institution's host";
      }
      const railJobs = Object.entries(RAIL_SUMMARIES)
        .filter(([rail]) => endpoints[rail])
        .map(async ([rail, summarize]) => [rail, await probeRailInfo(endpoints[rail], summarize)]);
      for (const [rail, summary] of await Promise.all(railJobs)) {
        result.rails[rail] = summary;
      }
      if (endpoints.sep10) {
        const placeholder = placeholderFailure(endpoints.sep10);
        result.sep10 = placeholder
          ? { url: endpoints.sep10, status: null, alive: false, ...placeholder }
          : await checkSep10Liveness(endpoints.sep10);
      }
      return result;
    } catch (err) {
      last = `${err?.name ?? 'Error'}${err?.cause?.code ? `:${err.cause.code}` : ''}`;
      if (i === 0 && DNS_RETRY_CODES.has(err?.cause?.code)) await sleep(DNS_RETRY_DELAY_MS);
    }
  }
  return { domain, reachable: false, reason: last };
}

// Sources that list asset issuers in bulk. Nearly all of what they return is plain
// tokens and dead sites, so being named here says nothing about being an anchor.
const BULK_SOURCE_RE =
  /^(?:horizon-assets|stellar\.expert-directory|stellar\.expert-assets|top-assets:.+)$/;

/**
 * Drop the domains that only bulk sources know and that offer no transfer service.
 * They number in the thousands; keeping them would bury the anchors in the snapshot
 * and the committed roster. A domain already on the roster is kept, so the fleet
 * still remembers an anchor that has gone quiet.
 *
 * @template {{ domain: string, sources?: string[] }} T
 * @param {T[]} results
 * @param {Iterable<string>} [roster] domains already in the committed census
 * @returns {T[]}
 */
export function dropPlainIssuers(results, roster = []) {
  const known = new Set(roster);
  return results.filter(
    (r) =>
      tierOf(r) !== 'listed' ||
      known.has(r.domain) ||
      (r.sources ?? []).some((source) => !BULK_SOURCE_RE.test(source))
  );
}

/** Map over items with a fixed concurrency limit. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

async function main() {
  const asJson = process.argv.includes('--json');
  const asRecheck = process.argv.includes('--recheck');
  const concurrency = parseConcurrency(process.argv.slice(2), process.env);
  const censusDomains = censusPath ? await readCensus(censusPath) : [];
  const { candidates, sources: usedSources } = await collectCandidates({
    sources: flagValue('--sources'),
  });
  const sourcesByDomain = new Map(
    candidates.map((candidate) => [candidate.domain, candidate.sources])
  );
  // The persistent census roster is merged in on top of the collected sources.
  for (const domain of censusDomains) {
    if (!sourcesByDomain.has(domain)) sourcesByDomain.set(domain, ['census']);
  }
  const surveyed = await mapLimit([...sourcesByDomain.keys()].sort(), concurrency, classify);
  for (const result of surveyed) result.sources = sourcesByDomain.get(result.domain) ?? [];
  const results = dropPlainIssuers(surveyed, censusDomains);
  const domains = results.map((result) => result.domain);

  // Persist the surveyed roster back to the census so it accumulates over time.
  if (censusPath) await writeCensus(censusPath, domains);

  const live = results.filter((r) => r.reachable);
  const dead = results.filter((r) => !r.reachable && !r.excluded);
  const any6 = live.filter((r) => r.sep6);
  const any24 = live.filter((r) => r.sep24);
  const both = live.filter((r) => r.sep6 && r.sep24);
  const only6 = live.filter((r) => r.sep6 && !r.sep24);
  const only24 = live.filter((r) => r.sep24 && !r.sep6);
  const transferCapable = live.filter((r) => (r.sep6 || r.sep24) && !r.excluded);
  const issuerOnly = live.filter((r) => !r.sep6 && !r.sep24);
  const { railFailureKinds, misconfiguredDomains } = summarizeRailFailures(results);
  const generatedAt = new Date().toISOString();

  if (censusOutPath) {
    const registryAnchors = parseRegistryAnchors(
      extractAnchorsArray(readFileSync(ANCHORS_PATH, 'utf-8'))
    );
    let listedAnchors = [];
    try {
      listedAnchors = readListedAnchors();
    } catch (e) {
      console.warn(`[anchor-survey] warning: failed to read listed anchors: ${e.message}`);
    }
    const census = publishedCensus(
      buildCensus(results, registryAnchors, generatedAt, listedAnchors)
    );
    writeFileSync(censusOutPath, JSON.stringify(census, null, 2) + '\n');
  }

  // Fleet tiers (#1319). Every result is tagged in place, then grouped into
  // domain lists so downstream consumers (the diff, the re-crawl) can track
  // movement between tiers without re-deriving the classification.
  for (const result of results) {
    result.tier = tierOf(result);
  }
  const tiers = {
    routable: results.filter((r) => r.tier === 'routable').map((r) => r.domain),
    healthOnly: results.filter((r) => r.tier === 'health-only').map((r) => r.domain),
    listed: results.filter((r) => r.tier === 'listed').map((r) => r.domain),
    excluded: results.filter((r) => r.tier === 'excluded').map((r) => r.domain),
  };

  if (asRecheck) {
    console.log(renderRecheck(dead, new Date().toISOString().slice(0, 10)));
    return;
  }

  if (asJson) {
    const excludedReasons = Object.fromEntries(
      results.filter((r) => r.excluded).map((r) => [r.domain, r.excludedReason ?? r.excluded])
    );
    console.log(
      JSON.stringify(
        {
          generatedAt,
          // Legacy single-source field for older readers; `sources` lists what ran.
          source: DIRECTORY_URL,
          sources: usedSources,
          totals: {
            tagged: domains.length,
            reachable: live.length,
            unreachable: dead.length,
            transferCapable: transferCapable.length,
            issuerOnly: issuerOnly.length,
            sep6: any6.length,
            sep24: any24.length,
            both: both.length,
            only6: only6.length,
            only24: only24.length,
            sep38: live.filter((r) => r.sep38).length,
            sep31: live.filter((r) => r.sep31).length,
            fiat: {
              fiat: live.filter((r) => r.fiat === 'fiat').length,
              cryptoOnly: live.filter((r) => r.fiat === 'crypto-only').length,
              unknown: live.filter((r) => r.fiat === 'unknown').length,
            },
            capabilities: Object.fromEntries(
              CAPABILITY_KEYS.map((sep) => [sep, live.filter((r) => r.capabilities?.[sep]).length])
            ),
            ipv4Fallbacks: { ...ipv4FallbackStats },
            railFailureKinds,
            tiers: {
              routable: tiers.routable.length,
              healthOnly: tiers.healthOnly.length,
              listed: tiers.listed.length,
              excluded: tiers.excluded.length,
            },
          },
          tiers,
          excludedReasons,
          transferCapableDomains: transferCapable.map((r) => r.domain),
          issuerOnlyDomains: issuerOnly.map((r) => r.domain),
          unreachableDomains: dead.map((r) => r.domain),
          misconfiguredDomains,
          results,
        },
        null,
        2
      )
    );
    return;
  }

  const line = (label, n) => console.log(`  ${label.padEnd(28)}${n}`);
  console.log(`Stellar anchor fleet survey — ${new Date().toISOString()}`);
  console.log(`Sources: ${usedSources.join(', ')}\n`);
  line('candidate domains:', domains.length);
  line('stellar.toml reachable:', live.length);
  line('unreachable / no toml:', dead.length);
  console.log('\nFleet tiers:');
  line('routable:', tiers.routable.length);
  line('health-only:', tiers.healthOnly.length);
  line('listed:', tiers.listed.length);
  line('excluded:', tiers.excluded.length);
  console.log('  (routable = live withdraw rail; fiat vs crypto is judged at onboarding)');
  console.log(`\nOf the ${live.length} live tomls:`);
  line('transfer-capable:', transferCapable.length);
  line('issuer-only:', issuerOnly.length);
  line('SEP-6 (any):', any6.length);
  line('SEP-24 (any):', any24.length);
  line('SEP-6 only:', only6.length);
  line('SEP-24 only:', only24.length);
  line('both SEP-6 & SEP-24:', both.length);
  line('also SEP-38 quotes:', live.filter((r) => r.sep38).length);
  line('also SEP-31 payments:', live.filter((r) => r.sep31).length);
  line('also SEP-45 sign-in:', live.filter((r) => r.capabilities?.sep45).length);
  line('misconfigured endpoints:', misconfiguredDomains.length);
  line(
    'IPv4 fallbacks (ok/tried):',
    `${ipv4FallbackStats.succeeded}/${ipv4FallbackStats.attempted}`
  );
  console.log(`\nTransfer-capable: ${transferCapable.map((r) => r.domain).join(', ')}`);
}

// Guard the run so the module stays importable for tests (parseTomlEndpoints
// et al.) without kicking off a full survey crawl on import.
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
