import { ANCHORS, CORRIDORS, VISIBLE_CORRIDORS } from '@/constants/anchors';
import { TESTNET_ANCHORS } from '@/constants/testnet-anchors';
import { IS_TESTNET_APP } from '@/lib/stellar/app-network';
import type { Anchor, Corridor } from '@/types';

/**
 * Lanes a testnet build may cash out through. They live here and not in
 * TESTNET_ANCHORS, which stays corridor-free so that nothing on mainnet can route
 * to a testnet anchor.
 */
const TESTNET_LANES: Readonly<Record<string, string[]>> = {
  'testnet-testanchor': ['usdc-usd'],
};

/** The anchors this build quotes, checks and pays: one network's, never both. */
export const APP_ANCHORS: Anchor[] = IS_TESTNET_APP
  ? TESTNET_ANCHORS.map((anchor) => ({ ...anchor, corridors: TESTNET_LANES[anchor.id] ?? [] }))
  : ANCHORS;

/** The corridors this build offers. */
export const APP_CORRIDORS: Corridor[] = IS_TESTNET_APP
  ? CORRIDORS.filter((c) => Object.values(TESTNET_LANES).some((ids) => ids.includes(c.id)))
  : VISIBLE_CORRIDORS;

/**
 * The corridor a page opens on when the link names none. It must be one of
 * APP_CORRIDORS, or the picker and the table show different corridors.
 */
export const DEFAULT_CORRIDOR_ID = IS_TESTNET_APP ? (APP_CORRIDORS[0]?.id ?? '') : 'usdc-brl';
