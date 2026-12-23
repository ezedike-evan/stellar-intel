import { ANCHORS } from '@/constants/anchors';
import { TESTNET_ANCHORS, anchorsForNetwork } from '@/constants/testnet-anchors';
import type { AnchorNetwork } from '@/types';

const domainsOf = (anchor: { homeDomain: string; serviceDomain?: string | undefined }) =>
  [anchor.homeDomain, anchor.serviceDomain ?? anchor.homeDomain].map((d) => d.toLowerCase());

/** Domain to anchor id for one network (home and service domains, lower-cased). */
export function domainToAnchorIdForNetwork(network: AnchorNetwork): Record<string, string> {
  const map: Record<string, string> = {};
  for (const anchor of anchorsForNetwork(network)) {
    for (const domain of domainsOf(anchor)) map[domain] = anchor.id;
  }
  return map;
}

/**
 * Probe rows that belong to `network`. A domain in neither registry is treated
 * as mainnet: those are rows from delisted mainnet anchors.
 */
export function probeRowsForNetwork<T extends { domain: string }>(
  rows: readonly T[],
  network: AnchorNetwork
): T[] {
  const testnet = new Set(TESTNET_ANCHORS.flatMap(domainsOf));
  const mainnet = new Set(ANCHORS.flatMap(domainsOf));
  return rows.filter((row) => {
    const domain = row.domain.toLowerCase();
    const isTestnetOnly = testnet.has(domain) && !mainnet.has(domain);
    return network === 'testnet' ? isTestnetOnly : !isTestnetOnly;
  });
}
