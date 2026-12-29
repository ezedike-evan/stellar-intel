import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { registryStats } from '@/constants/anchors';
import {
  FLEET_END,
  FLEET_START,
  committedCensusCounts,
  renderFleetBlock,
  replaceFleetBlock,
} from '../scripts/emit-readme-fleet.mjs';

const STATS = { anchors: 11, corridors: 9, countries: 8 };
const COUNTS = { routable: 4, healthOnly: 3, listed: 12, excluded: 2 };

describe('renderFleetBlock', () => {
  it('states the registry numbers as digits', () => {
    const block = renderFleetBlock(STATS);

    expect(block).toContain('**11 registered anchors**');
    expect(block).toContain('9 corridors');
    expect(block).toContain('8 countries');
    expect(block).toContain('probed several times a day across four signals');
    expect(block).not.toMatch(/\b(six|seven|eleven)\b/i);
  });

  it('adds the directory sentence when the census has counts', () => {
    expect(renderFleetBlock(STATS, COUNTS)).toContain(
      'The directory lists 4 routable, 3 health-only and 12 listed operators.'
    );
  });

  it('leaves the directory sentence out for a missing or empty census', () => {
    expect(renderFleetBlock(STATS, null)).not.toContain('directory');
    expect(renderFleetBlock(STATS)).not.toContain('directory');
    expect(
      renderFleetBlock(STATS, { routable: 0, healthOnly: 0, listed: 0, excluded: 5 })
    ).not.toContain('directory');
  });

  it('puts nothing in the block that could break the markdown around it', () => {
    const block = renderFleetBlock(STATS, COUNTS);

    expect(block).not.toContain('\n');
    expect(block).not.toContain(FLEET_START);
    expect(block).not.toContain(FLEET_END);
  });
});

describe('replaceFleetBlock', () => {
  const readme = `# Title\n\n1. **The record.** ${FLEET_START}old text${FLEET_END} Samples accumulate.\n\nOther prose.\n`;

  it('replaces only what is between the markers and keeps the markers', () => {
    const out = replaceFleetBlock(readme, 'NEW');

    expect(out).toBe(
      `# Title\n\n1. **The record.** ${FLEET_START}NEW${FLEET_END} Samples accumulate.\n\nOther prose.\n`
    );
  });

  it('is idempotent', () => {
    const once = replaceFleetBlock(readme, 'NEW');

    expect(replaceFleetBlock(once, 'NEW')).toBe(once);
  });

  it('replaces a block that spans lines', () => {
    const multi = `a ${FLEET_START}\nline one\nline two\n${FLEET_END} b`;

    expect(replaceFleetBlock(multi, 'X')).toBe(`a ${FLEET_START}X${FLEET_END} b`);
  });

  it('throws when a marker is missing', () => {
    expect(() => replaceFleetBlock('no markers here', 'x')).toThrow(/exactly one/);
    expect(() => replaceFleetBlock(`${FLEET_START} only a start`, 'x')).toThrow(/found 1 and 0/);
    expect(() => replaceFleetBlock(`only an end ${FLEET_END}`, 'x')).toThrow(/found 0 and 1/);
  });

  it('throws when a marker is doubled', () => {
    expect(() =>
      replaceFleetBlock(`${FLEET_START}a${FLEET_END} ${FLEET_START}b${FLEET_END}`, 'x')
    ).toThrow(/found 2 and 2/);
  });

  it('throws when the end comes before the start', () => {
    expect(() => replaceFleetBlock(`${FLEET_END} text ${FLEET_START}`, 'x')).toThrow(/before/);
  });
});

describe('README.md fleet numbers', () => {
  const readme = readFileSync(join(__dirname, '..', 'README.md'), 'utf-8');

  it('match the registry: adding an anchor without regenerating fails here', () => {
    const expected = replaceFleetBlock(
      readme,
      renderFleetBlock(registryStats(), committedCensusCounts())
    );

    expect(
      readme,
      "README fleet numbers are stale — run 'npm run emit-readme-fleet' and commit the result"
    ).toBe(expected);
  });

  it('keeps one marker pair and no hard-coded count of today’s anchors outside it', () => {
    expect(readme.split(FLEET_START)).toHaveLength(2);
    expect(readme.split(FLEET_END)).toHaveLength(2);

    const outside = readme.replace(new RegExp(`${FLEET_START}[\\s\\S]*?${FLEET_END}`), '');
    expect(outside).not.toMatch(/\b(six|seven|eleven) today\b/i);
    expect(outside).not.toMatch(/\bSix registered anchors\b/);
  });
});

describe('committedCensusCounts', () => {
  it('is null for a census with no rows and the counts for one with rows', () => {
    expect(committedCensusCounts({ counts: COUNTS, rows: [] })).toBeNull();
    expect(committedCensusCounts({ counts: COUNTS, rows: [{} as never] })).toEqual(COUNTS);
  });
});
