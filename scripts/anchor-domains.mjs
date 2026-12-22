// Which anchor domains the nightly TOML probe visits, and what it expects of each.
//
// Read from constants/anchors.ts rather than imported, so the nightly job needs no TypeScript
// toolchain and cannot drift from the app's source of truth. Each line is
// `<domain><TAB><state>` where state is:
//
//   sep24     the anchor registers SEP-24, so its TOML must advertise TRANSFER_SERVER_SEP0024
//             and that endpoint's /info must answer
//   nosep24   registered for other rails only (cowrie.exchange); SEP-24 is not demanded
//   off       switched off in the registry (`healthChecksOff: true`): not probed. The nightly
//             names it in its report instead of dropping it or failing on it. Delete the flag
//             to probe it again.
//
// Usage: node scripts/anchor-domains.mjs

import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/**
 * @param {string} source Contents of constants/anchors.ts
 * @returns {{ domain: string, state: 'sep24' | 'nosep24' | 'off' }[]}
 */
export function anchorDomainEntries(source) {
  // Registry entries are flat object literals (no nested braces), so each one can be matched
  // whole and read for its fields.
  const re = /\{[^{}]*homeDomain:\s*['"]([^'"]+)['"][^{}]*\}/g;
  /** @type {Map<string, { sep24: boolean, off: boolean }>} */
  const wants = new Map();
  let match;
  while ((match = re.exec(source))) {
    const sep24 = /seps:\s*\[[^\]]*['"]sep24['"]/.test(match[0]);
    const off = /healthChecksOff:\s*true/.test(match[0]);
    const prev = wants.get(match[1]);
    // A domain shared by several entries is skipped only when every one of them is off.
    wants.set(match[1], {
      sep24: (prev?.sep24 ?? false) || sep24,
      off: (prev?.off ?? true) && off,
    });
  }
  return [...wants].map(([domain, { sep24, off }]) => ({
    domain,
    state: off ? 'off' : sep24 ? 'sep24' : 'nosep24',
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const source = await readFile(new URL('../constants/anchors.ts', import.meta.url), 'utf8');
  for (const { domain, state } of anchorDomainEntries(source)) console.log(`${domain}\t${state}`);
}
