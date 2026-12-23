import type { AnchorNetwork } from '@/types';

export const NETWORK_PARAM_VALUES = ['mainnet', 'testnet'] as const;

export type NetworkParseResult =
  { ok: true; network: AnchorNetwork } | { ok: false; message: string };

/**
 * Parses the `?network=` query parameter. Absent or empty means mainnet, so a
 * caller only ever sees testnet data by asking for it. Case-sensitive.
 */
export function parseNetworkParam(value: string | null): NetworkParseResult {
  if (value === null || value === '') return { ok: true, network: 'mainnet' };

  const network = NETWORK_PARAM_VALUES.find((candidate) => candidate === value);
  if (network) return { ok: true, network };

  return {
    ok: false,
    message: `Invalid network "${value}" — expected one of ${NETWORK_PARAM_VALUES.join(', ')}.`,
  };
}
