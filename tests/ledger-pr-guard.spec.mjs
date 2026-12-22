import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { degradedTransitions, formatTransitions } from '../scripts/ledger-pr-guard.mjs';

const entry = (degraded, extra = {}) => ({
  consecutiveFailures: degraded ? 3 : 0,
  degraded,
  lastCheckedAt: '2026-12-14T03:00:00.000Z',
  ...extra,
});
const ledger = (anchors) => ({
  generatedAt: '2026-12-14T03:00:00.000Z',
  thresholdNights: 3,
  anchors,
});

describe('degradedTransitions', () => {
  it('returns nothing when no flag changes', () => {
    const l = ledger({ a: entry(false), b: entry(true) });
    expect(degradedTransitions(l, structuredClone(l))).toEqual([]);
  });

  it('reports false -> true', () => {
    expect(degradedTransitions(ledger({ a: entry(false) }), ledger({ a: entry(true) }))).toEqual([
      { anchorId: 'a', from: false, to: true },
    ]);
  });

  it('reports true -> false', () => {
    expect(degradedTransitions(ledger({ a: entry(true) }), ledger({ a: entry(false) }))).toEqual([
      { anchorId: 'a', from: true, to: false },
    ]);
  });

  it('ignores streak and timestamp changes', () => {
    const before = ledger({ a: entry(false, { consecutiveFailures: 1 }) });
    const after = ledger({
      a: entry(false, { consecutiveFailures: 2, lastCheckedAt: '2026-12-15T03:00:00.000Z' }),
    });
    expect(degradedTransitions(before, after)).toEqual([]);
  });

  it('reports anchors present on one side only, sorted by id', () => {
    const before = ledger({ z: entry(true) });
    const after = ledger({ m: entry(false) });
    expect(degradedTransitions(before, after)).toEqual([
      { anchorId: 'm', from: null, to: false },
      { anchorId: 'z', from: true, to: null },
    ]);
  });

  it('formats a Markdown list', () => {
    expect(formatTransitions([{ anchorId: 'anclap', from: false, to: true }])).toBe(
      '- `anclap`: degraded false -> true'
    );
  });
});

describe('ledger-pr-guard CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-guard-'));
  const write = (name, value) => {
    const p = join(dir, name);
    writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value));
    return p;
  };
  const run = (before, after) =>
    spawnSync(
      process.execPath,
      ['scripts/ledger-pr-guard.mjs', '--before', before, '--after', after],
      {
        encoding: 'utf8',
      }
    );

  it('exits 0 when nothing flips', () => {
    const p = write('same.json', ledger({ a: entry(false) }));
    const r = run(p, p);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('exits 3 and names the anchor when a flag flips', () => {
    const r = run(
      write('b.json', ledger({ cowrie: entry(false) })),
      write('a.json', ledger({ cowrie: entry(true) }))
    );
    expect(r.status).toBe(3);
    expect(r.stdout).toContain('cowrie');
  });

  it('exits 1 on a non-JSON file', () => {
    const r = run(write('bad.json', 'not json'), write('ok.json', ledger({})));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('ledger-pr-guard');
  });
});

describe('nightly.yml wiring', () => {
  const yml = readFileSync('.github/workflows/nightly.yml', 'utf8');

  it('runs the guard and enables auto-merge', () => {
    expect(yml).toContain('ledger-pr-guard.mjs');
    expect(yml).toContain('gh pr merge "$BRANCH" --auto --squash');
  });

  it('dispatches the required closing-keywords check on the bot branch', () => {
    expect(yml).toContain('gh workflow run one-issue-per-pr.yml --ref "$BRANCH"');
    expect(readFileSync('.github/workflows/one-issue-per-pr.yml', 'utf8')).toMatch(
      /workflow_dispatch/
    );
  });
});
