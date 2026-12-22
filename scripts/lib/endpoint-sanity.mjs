// SEP endpoints that were never filled in (#2527).
//
// Some stellar.toml files advertise a template host (`api.domain.com`), a local
// address, or Stellar's own network services as their transfer server. None of
// them can be an anchor's endpoint, so the survey records them as misconfigured
// instead of requesting them.

import { registrableDomain } from './impersonation.mjs';

/** Template domains left in place of a real one. `example.com` is not here: tests use it. */
export const PLACEHOLDER_DOMAINS = [
  'domain.com',
  'yourdomain.com',
  'your-domain.com',
  'mydomain.com',
  'my-domain.com',
  'yoursite.com',
];

/** Stellar network services, which are never an anchor's transfer server. */
export const STELLAR_NETWORK_HOSTS = [
  'api.stellar.org',
  'horizon.stellar.org',
  'horizon-testnet.stellar.org',
  'horizon-futurenet.stellar.org',
  'friendbot.stellar.org',
  'soroban-testnet.stellar.org',
];

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.invalid'];

/** Loopback, RFC 1918 or unspecified address, by name or literal. */
function isLocalHost(host) {
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true;
  if (LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!ipv4) return false;
  const [first, second] = [Number(ipv4[1]), Number(ipv4[2])];
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

/**
 * Why an advertised endpoint cannot be real, or null when nothing is wrong with
 * its host (or the value is not a URL).
 *
 * @param {string} url
 * @returns {string | null}
 */
export function misconfiguredEndpointReason(url) {
  let host;
  try {
    host = new URL(url).hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '');
  } catch {
    return null;
  }

  if (isLocalHost(host)) return `local or private host ${host}`;
  if (PLACEHOLDER_DOMAINS.includes(registrableDomain(host))) return `placeholder host ${host}`;
  if (STELLAR_NETWORK_HOSTS.includes(host)) {
    return `Stellar network host ${host}, not a transfer server`;
  }
  return null;
}
