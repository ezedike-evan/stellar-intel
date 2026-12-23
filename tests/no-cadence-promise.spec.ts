import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path/posix';

// #2525 — the site must not promise a five-minute probe cadence. The measured
// cadence lives on /methodology; a fixed number anywhere else goes stale.

export const CADENCE_PROMISE =
  /every (5|five) minutes|\b(5|five)-minute (clock|cadence)\b|between probes/i;

const ROOTS = ['app', 'components', 'lib/seo'];

/** Lines that match but do not describe how often anchors are probed. */
const ALLOWED: Array<{ file: string; text: string }> = [
  // How often the page itself refreshes, which is true.
  { file: 'app/anchors/standings/page.tsx', text: 'The page revalidates every 5 minutes' },
  // A JSDoc example of an ISO 8601 duration.
  { file: 'lib/seo/jsonld.ts', text: 'Example: `"PT5M"` (every 5 minutes).' },
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

describe('no five-minute probe cadence promise (#2525)', () => {
  it('no page, component, share card or JSON-LD states one', () => {
    const hits: string[] = [];
    for (const file of ROOTS.flatMap(sourceFiles)) {
      readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .forEach((line, index) => {
          if (!CADENCE_PROMISE.test(line)) return;
          if (ALLOWED.some((a) => a.file === file && line.includes(a.text))) return;
          hits.push(`${file}:${index + 1}: ${line.trim()}`);
        });
    }

    expect(hits).toEqual([]);
  });

  it.each(['probed every 5 minutes', 'on a five-minute clock', 'between probes'])(
    'matches "%s"',
    (text) => {
      expect(text).toMatch(CADENCE_PROMISE);
    }
  );

  it.each(['Make your first API call in under 5 minutes', 'against a 5-minute reference'])(
    'does not match "%s"',
    (text) => {
      expect(text).not.toMatch(CADENCE_PROMISE);
    }
  );
});
