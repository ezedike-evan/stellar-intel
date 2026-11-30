// Records the on-chain home_domain of every issuer account in the issuer
// listings (constants/listed-anchors) from Horizon mainnet, into the dated
// snapshot that tests/listed-anchors.home-domain.spec.ts reads without network.
//
// Usage: node scripts/record-listed-home-domains.mjs

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readListedAnchors } from './lib/listed-seeds.mjs';

const HORIZON = 'https://horizon.stellar.org';
const OUT = fileURLToPath(
  new URL('../tests/fixtures/listed/issuer-home-domains.json', import.meta.url)
);

const issuers = [
  ...new Set(
    readListedAnchors()
      .filter((entry) => entry.kind === 'issuer')
      .flatMap((entry) => entry.assets.map((asset) => asset.issuer))
  ),
].sort();

/** One account's home_domain, or null when it has none. Retries network errors. */
async function readHomeDomain(issuer, attempts = 5) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(`${HORIZON}/accounts/${issuer}`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Horizon returned ${res.status} for ${issuer}`);
      return (await res.json()).home_domain ?? null;
    } catch (error) {
      if (attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
}

// A failed read throws before the write, so a partial snapshot is never saved.
const homeDomains = {};
for (const issuer of issuers) homeDomains[issuer] = await readHomeDomain(issuer);

const snapshot = {
  $comment:
    'Dated snapshot of each listed issuer account home_domain. Do not edit by hand; run node scripts/record-listed-home-domains.mjs.',
  source: HORIZON,
  recordedAt: new Date().toISOString().slice(0, 10),
  homeDomains,
};
writeFileSync(OUT, `${JSON.stringify(snapshot, null, 2)}\n`);
console.log(`Recorded ${issuers.length} issuer accounts to ${OUT}`);
