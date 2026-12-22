// @vitest-environment node
//
// Live check: every anchor in the registry still serves a parseable
// stellar.toml that advertises the SEPs the registry claims for it (#1409).
//
// Run only by `npm run test:live` (the scheduled live-anchor-checks workflow),
// never by `npm test`. A failure here means a third-party anchor changed or is
// down, not that this repository regressed, which is why it lives apart from
// the mocked suite. See tests/live/README.md.

import { beforeEach, describe, expect, it } from 'vitest';
import { ANCHORS } from '@/constants/anchors';
import { _clearTomlCache, resolveToml } from '@/lib/stellar/sep1';

// An anchor switched off in the registry (healthChecksOff, see docs/anchors/delisted.md) is
// reported as skipped, by name, in every run. It is not hidden and not made to pass; deleting
// the flag in constants/anchors.ts runs its check again. Every other anchor is still checked.
const PROBED = ANCHORS.filter((anchor) => !anchor.healthChecksOff);
const SWITCHED_OFF = ANCHORS.filter((anchor) => anchor.healthChecksOff);

describe('registered anchors serve the stellar.toml the registry claims', () => {
  beforeEach(() => {
    _clearTomlCache();
  });

  it.skip.each(SWITCHED_OFF)('$id: switched off, not probed', () => {});

  it.each(PROBED)(
    '$id',
    async (anchor) => {
      const domain = anchor.serviceDomain ?? anchor.homeDomain;

      // The app's own fetch and parse, not a re-implementation of it.
      const result = await resolveToml(domain);
      expect(
        result.ok,
        `${anchor.id}: stellar.toml for ${domain} did not resolve: ${result.ok ? '' : result.error}`
      ).toBe(true);
      if (!result.ok) return;

      for (const sep of anchor.seps ?? []) {
        expect(
          result.data.capabilities[sep],
          `${anchor.id}: ${domain} does not advertise ${sep}, which the registry claims`
        ).toBe(true);
      }
    },
    30_000
  );
});
