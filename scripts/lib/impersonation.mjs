// Look-alike / impersonation toml detection (ANC050).
//
// The census found stellar.toml files on look-alike domains (`vanguard.co.com`,
// `goldmansachs.com.co`, `*.pages.dev`) whose TRANSFER_SERVER / WEB_AUTH_ENDPOINT
// point at real institutions' API hosts (`api.vanguard.com`) or at
// `api.stellar.org`. Any crawler that trusts toml contents counts them as
// transfer-capable anchors, so the survey flags them (`excluded:
// 'impersonation' in scripts/anchor-survey.mjs) instead of counting them.
//
// Deliberately dependency-free: no full public-suffix list, just the small
// MULTI_PART_SUFFIXES table the census needed.

/**
 * Multi-label public suffixes the census hit. A host whose last two labels
 * are one of these is registered one level deeper (e.g. `vanguard.co.com`,
 * not `co.com`).
 */
export const MULTI_PART_SUFFIXES = [
  'co.com',
  'com.co',
  'com.de',
  'pages.dev',
  'com.ph',
  'com.br',
  'com.ar',
  'co.uk',
  'com.au',
  'co.za',
];

/** Multi-part suffixes used by look-alike financial brand domains observed in the survey. */
export const LOOKALIKE_SUFFIXES = ['co.com', 'com.co', 'com.de'];

/**
 * Domains seen posing as an institution in ways the heuristics below miss: fake
 * US regulators and fake ETF tokens. Never published in the census.
 */
export const KNOWN_IMPERSONATORS = new Set([
  'cftc.gov.com.bz',
  'sec.usa.com.im',
  'etfs.broker',
  'currency.etfs.broker',
]);

/**
 * Known financial brand names observed impersonated on look-alike suffixes.
 * Keep sorted; every addition needs a census example.
 */
export const FINANCIAL_BRANDS = [
  'americanfunds',
  'amundi',
  'blackrock',
  'bnymellon',
  'direxion',
  'fidelity',
  'franklintempleton',
  'goldmansachs',
  'grayscale',
  'innovatoretfs',
  'invesco',
  'ishares',
  'jpmorgan',
  'jpmorganchase',
  'metatrader4',
  'metatrader5',
  'morganstanley',
  'proshares',
  'schwab',
  'sgx',
  'spdr',
  'statestreet',
  'vaneck',
  'vanguard',
  'wisdomtree',
];

/**
 * Best-effort registrable domain: the last two labels, or the last three
 * when the last two form a known multi-part suffix.
 *
 * @param {string} host
 * @returns {string | null} lower-cased registrable domain, or null for empty input
 */
export function registrableDomain(host) {
  if (typeof host !== 'string') return null;
  const normalized = host.trim().toLowerCase().replace(/\.+$/, '');
  if (!normalized) return null;
  const labels = normalized.split('.');
  if (labels.length < 2) return normalized;
  if (MULTI_PART_SUFFIXES.includes(labels.slice(-2).join('.')) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return labels.slice(-2).join('.');
}

/**
 * Checks whether a domain (or any subdomain of it) pairs a known financial
 * brand name with a look-alike multi-part suffix. Pure domain-only check that
 * runs before any HTTP request is made.
 *
 * @param {unknown} domain
 * @returns {{ brand: string; suffix: string; registrable: string } | null}
 */
export function lookalikeOf(domain) {
  if (typeof domain !== 'string') return null;
  const registrable = registrableDomain(domain);
  if (!registrable) return null;
  const dot = registrable.indexOf('.');
  if (dot <= 0) return null;
  const brand = registrable.slice(0, dot);
  const suffix = registrable.slice(dot + 1);
  if (LOOKALIKE_SUFFIXES.includes(suffix) && FINANCIAL_BRANDS.includes(brand)) {
    return { brand, suffix, registrable };
  }
  return null;
}

/** Host is stellar.org itself or a subdomain of it. */
function isStellarOrgHost(host) {
  return host === 'stellar.org' || host.endsWith('.stellar.org');
}

/** Lower-cased labels of a domain, for brand-borrowing checks. */
function labelsOf(domain) {
  return String(domain ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
    .split('.')
    .filter(Boolean);
}

/**
 * True when ANY endpoint URL points at a host whose registrable domain differs
 * from the toml domain's AND at least one impersonation signal holds:
 * (a) brand borrowing — the first label of the endpoint's registrable domain
 * appears as a label of the toml domain; (b) stellar.org rail — the endpoint
 * host is stellar.org (or a subdomain) while the toml domain is not under
 * stellar.org; (c) the toml domain itself sits under `.co.com` / `.com.co`.
 *
 * @param {string} tomlDomain the domain the stellar.toml was fetched from
 * @param {Array<string | null | undefined>} endpointUrls SEP endpoint URLs
 * @returns {boolean}
 */
export function isImpersonation(tomlDomain, endpointUrls) {
  if (typeof tomlDomain !== 'string' || !Array.isArray(endpointUrls)) return false;
  const tomlLabels = labelsOf(tomlDomain);
  if (tomlLabels.length === 0) return false;
  const tomlHost = tomlLabels.join('.');
  const tomlRegistrable = registrableDomain(tomlHost);

  for (const value of endpointUrls) {
    if (typeof value !== 'string' || !value) continue;
    let host;
    try {
      host = new URL(value).hostname.toLowerCase();
    } catch {
      continue;
    }
    if (!host || host === tomlHost) continue;
    const endpointRegistrable = registrableDomain(host);
    if (!endpointRegistrable || endpointRegistrable === tomlRegistrable) continue;

    // (c) look-alike suffix on the toml side alone is enough.
    if (tomlHost.endsWith('.co.com') || tomlHost.endsWith('.com.co')) return true;
    // (a) the endpoint's brand appears inside the toml domain's labels.
    if (tomlLabels.includes(endpointRegistrable.split('.')[0])) return true;
    // (b) someone else's toml pointing rails at stellar.org infrastructure.
    if (isStellarOrgHost(host) && !isStellarOrgHost(tomlHost)) return true;
  }
  return false;
}
