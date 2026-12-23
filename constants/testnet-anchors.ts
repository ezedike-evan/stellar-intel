import { ANCHORS } from '@/constants/anchors';
import type { Anchor, AnchorNetwork } from '@/types';

/**
 * The on-chain record has no network field, so this id prefix is what keeps a
 * testnet anchor apart from the mainnet fleet there.
 */
export const TESTNET_ANCHOR_ID_PREFIX = 'testnet-';

/**
 * Anchors on Stellar testnet. Watch-only: never merged into `ANCHORS`, so
 * nothing that quotes, routes or lists mainnet anchors can pick them up.
 */
export const TESTNET_ANCHORS: readonly Anchor[] = [
  // https://testanchor.stellar.org/.well-known/stellar.toml, checked 2026-12-15:
  //   NETWORK_PASSPHRASE = "Test SDF Network ; September 2015"
  //   WEB_AUTH_ENDPOINT, TRANSFER_SERVER (/sep6), TRANSFER_SERVER_SEP0024 (/sep24),
  //   DIRECT_PAYMENT_SERVER (/sep31), ANCHOR_QUOTE_SERVER (/sep38),
  //   WEB_AUTH_FOR_CONTRACTS_ENDPOINT (/sep45/auth)
  //   Currencies, all anchor_asset_type = "crypto", status = "test":
  //     SRT  GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6B
  //     USDC GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
  //     native
  {
    id: 'testnet-testanchor',
    name: 'Stellar test anchor (testnet)',
    homeDomain: 'testanchor.stellar.org',
    corridors: [],
    assetCode: 'USDC',
    assetIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    seps: ['sep6', 'sep10', 'sep24', 'sep31', 'sep38'],
    network: 'testnet',
  },
  // For Warden's `broken-anchor` refusal demo: every probe of it really fails,
  // so its record reads as down. Its payment-account mapping on the record
  // contract is set by the maintainer (#2448).
  {
    id: 'testnet-broken-anchor',
    name: 'Broken reference anchor (testnet)',
    homeDomain: 'broken-anchor.invalid',
    corridors: [],
    assetCode: 'USDC',
    assetIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    seps: ['sep24'],
    network: 'testnet',
    knownBad: true,
  },
];

/** RFC 2606 reserves `.invalid`: it never resolves and nobody can register it. */
export const KNOWN_BAD_DOMAIN_SUFFIX = '.invalid';

export function isKnownBad(anchor: Pick<Anchor, 'knownBad'>): boolean {
  return anchor.knownBad === true;
}

/** The network an anchor operates on. Absent means mainnet. */
export function anchorNetwork(anchor: Pick<Anchor, 'network'>): AnchorNetwork {
  return anchor.network ?? 'mainnet';
}

/** Every registered anchor on `network`. */
export function anchorsForNetwork(network: AnchorNetwork): readonly Anchor[] {
  return network === 'testnet' ? TESTNET_ANCHORS : ANCHORS;
}

/** Looks an id up in both registries, mainnet first. */
export function findAnchorAnyNetwork(id: string): Anchor | undefined {
  return ANCHORS.find((a) => a.id === id) ?? TESTNET_ANCHORS.find((a) => a.id === id);
}

/** The network of a registered anchor id, or null for an unknown id. */
export function networkOfAnchorId(id: string): AnchorNetwork | null {
  const anchor = findAnchorAnyNetwork(id);
  return anchor ? anchorNetwork(anchor) : null;
}
