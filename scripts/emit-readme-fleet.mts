// Renders the README's fleet sentence from the registry, so the number of
// anchors in the README cannot drift from constants/anchors.ts (#2519).
//
// Usage:
//   npm run emit-readme-fleet            # rewrite README.md
//   npm run emit-readme-fleet -- --check # exit non-zero if README.md would change, write nothing
//
// The sentence lives between <!-- fleet:start --> and <!-- fleet:end -->; the
// markers stay. Like the other emitters it reads the registry through
// constants/anchors.ts, so it needs the same NEXT_PUBLIC_* variables as the build.

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registryStats, type RegistryStats } from '../constants/anchors.js';
import type { AnchorCensus } from '../types/index.js';

export const FLEET_START = '<!-- fleet:start -->';
export const FLEET_END = '<!-- fleet:end -->';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Counts from the committed census, or null when it has no rows to count. */
export function committedCensusCounts(
  census: Pick<AnchorCensus, 'counts' | 'rows'> = JSON.parse(
    readFileSync(resolve(repoRoot, 'constants/anchor-census-rows.json'), 'utf-8')
  ) as AnchorCensus
): AnchorCensus['counts'] | null {
  return census.rows.length > 0 ? census.counts : null;
}

/**
 * The fleet sentence. The directory sentence is added only when the census has
 * something to say: a count of zero operators is not worth a sentence.
 */
export function renderFleetBlock(
  stats: RegistryStats,
  censusCounts: AnchorCensus['counts'] | null = null
): string {
  const lines = [
    `**${stats.anchors} registered anchors** across ${stats.corridors} corridors in ${stats.countries} countries, probed several times a day across four signals — uptime, quote availability, issuer mismatch, TOML integrity.`,
  ];
  if (censusCounts && censusCounts.routable + censusCounts.healthOnly + censusCounts.listed > 0) {
    lines.push(
      censusCounts.listed > 0
        ? `The directory lists ${censusCounts.routable} routable, ${censusCounts.healthOnly} health-only and ${censusCounts.listed} listed operators.`
        : `The directory lists ${censusCounts.routable} routable and ${censusCounts.healthOnly} health-only operators.`
    );
  }
  return lines.join(' ');
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** Replaces everything between the fleet markers with `block`. Throws unless there is exactly one pair. */
export function replaceFleetBlock(readme: string, block: string): string {
  const starts = occurrences(readme, FLEET_START);
  const ends = occurrences(readme, FLEET_END);
  if (starts !== 1 || ends !== 1) {
    throw new Error(
      `README.md must contain exactly one ${FLEET_START} and one ${FLEET_END} (found ${starts} and ${ends})`
    );
  }
  const start = readme.indexOf(FLEET_START);
  const end = readme.indexOf(FLEET_END);
  if (end < start) {
    throw new Error(`${FLEET_END} comes before ${FLEET_START} in README.md`);
  }
  return `${readme.slice(0, start + FLEET_START.length)}${block}${readme.slice(end)}`;
}

function main(): void {
  const readmePath = resolve(repoRoot, 'README.md');
  const current = readFileSync(readmePath, 'utf-8');
  const next = replaceFleetBlock(
    current,
    renderFleetBlock(registryStats(), committedCensusCounts())
  );

  if (process.argv.includes('--check')) {
    if (next !== current) {
      console.error(
        "README fleet numbers are stale — run 'npm run emit-readme-fleet' and commit the result"
      );
      process.exit(1);
    }
    console.log('README fleet numbers are up to date.');
    return;
  }

  if (next === current) {
    console.log('README fleet numbers already up to date.');
    return;
  }
  writeFileSync(readmePath, next, 'utf-8');
  console.log(`README fleet numbers written to ${readmePath}`);
}

// Importing this file (the spec does) must not rewrite the README.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
