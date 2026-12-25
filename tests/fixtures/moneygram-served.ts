/**
 * Puts MoneyGram back in service for one test file.
 *
 * MoneyGram has been switched off since 2026-12-25, but many specs use it only as
 * their example anchor on usdc-ngn, usdc-kes, usdc-ghs, usdc-mxn or usdc-brl:
 * they test routing, rates, idempotency or audit, not who serves Nigeria. Import
 * this first in such a file. A spec about the registry itself must not use it.
 *
 * The registry is edited in place, before other modules derive anything from it.
 * Vitest isolates modules per file, so no other spec sees the change.
 */
import {
  ANCHORS,
  CORRIDORS,
  SERVED_CORRIDOR_IDS,
  V11_CORRIDOR_IDS,
  VISIBLE_CORRIDORS,
} from '@/constants/anchors';

const LANES = ['usdc-ngn', 'usdc-kes', 'usdc-ghs', 'usdc-mxn', 'usdc-brl'];

const moneygram = ANCHORS.find((anchor) => anchor.id === 'moneygram');
if (!moneygram) throw new Error('moneygram is not in the registry');

moneygram.corridors = [...LANES];
delete moneygram.retiredCorridors;
delete moneygram.retiredNotice;
delete moneygram.retiredSourceUrl;
delete moneygram.retiredSourceLabel;
delete moneygram.healthChecksOff;

for (const id of LANES) {
  (SERVED_CORRIDOR_IDS as Set<string>).add(id);
  (V11_CORRIDOR_IDS as Set<string>).delete(id);
}
VISIBLE_CORRIDORS.splice(
  0,
  VISIBLE_CORRIDORS.length,
  ...CORRIDORS.filter((c) => SERVED_CORRIDOR_IDS.has(c.id) && !V11_CORRIDOR_IDS.has(c.id))
);
