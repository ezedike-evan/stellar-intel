import { describe, expect, it } from 'vitest';
import {
  BADGE_STALE_AFTER_MS,
  badgeStatusFor,
  renderStatusBadge,
} from '@/lib/badges/anchor-status-badge';
import type { AnchorHealth } from '@/lib/stellar/anchors';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const hoursAgo = (h: number): string => new Date(NOW - h * HOUR).toISOString();

function health(over: Partial<AnchorHealth> = {}): AnchorHealth {
  return {
    consecutiveFailures: 0,
    degraded: false,
    lastCheckedAt: hoursAgo(2),
    lastStatus: 'ok',
    lastError: null,
    ...over,
  };
}

describe('badgeStatusFor', () => {
  it('is unknown, with no date, when the ledger has no entry', () => {
    expect(badgeStatusFor(undefined, NOW)).toEqual({ status: 'unknown', lastCheckedAt: null });
  });

  it('is down when the anchor is flagged degraded, even if the last check passed', () => {
    const at = hoursAgo(1);
    expect(
      badgeStatusFor(health({ degraded: true, lastStatus: 'ok', lastCheckedAt: at }), NOW)
    ).toEqual({
      status: 'down',
      lastCheckedAt: at,
    });
  });

  it('is down for a degraded anchor whose last check is also stale (degraded wins)', () => {
    expect(
      badgeStatusFor(health({ degraded: true, lastCheckedAt: hoursAgo(500) }), NOW).status
    ).toBe('down');
  });

  it('is unknown when the last check is missing, keeping the null', () => {
    expect(badgeStatusFor(health({ lastCheckedAt: null }), NOW)).toEqual({
      status: 'unknown',
      lastCheckedAt: null,
    });
  });

  it('is unknown when the last check cannot be parsed, keeping the text', () => {
    expect(badgeStatusFor(health({ lastCheckedAt: 'yesterday-ish' }), NOW)).toEqual({
      status: 'unknown',
      lastCheckedAt: 'yesterday-ish',
    });
  });

  it('treats 47 hours as fresh and 49 hours as stale, keeping the date', () => {
    expect(BADGE_STALE_AFTER_MS).toBe(48 * HOUR);

    expect(badgeStatusFor(health({ lastCheckedAt: hoursAgo(47) }), NOW).status).toBe('working');

    const stale = hoursAgo(49);
    expect(badgeStatusFor(health({ lastCheckedAt: stale }), NOW)).toEqual({
      status: 'unknown',
      lastCheckedAt: stale,
    });
  });

  it('is working for a fresh ok check', () => {
    expect(badgeStatusFor(health({ lastStatus: 'ok' }), NOW).status).toBe('working');
  });

  it('is degraded for a fresh failed check on an anchor not yet flagged degraded', () => {
    expect(badgeStatusFor(health({ lastStatus: 'fail', consecutiveFailures: 1 }), NOW).status).toBe(
      'degraded'
    );
  });

  it('is unknown for any other fresh status', () => {
    expect(badgeStatusFor(health({ lastStatus: 'unknown' }), NOW).status).toBe('unknown');
    expect(badgeStatusFor(health({ lastStatus: 'weird' }), NOW).status).toBe('unknown');
  });
});

describe('renderStatusBadge', () => {
  const render = (over: Partial<Parameters<typeof renderStatusBadge>[0]> = {}) =>
    renderStatusBadge({
      label: 'Cowrie Exchange',
      status: 'working',
      lastCheckedAt: '2026-12-10T03:04:05.000Z',
      ...over,
    });

  it('is a 20px svg with the label, the status and the date of the last check', () => {
    const svg = render();

    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg).toContain('height="20"');
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('role="img"');
    expect(svg).toContain('aria-label="Cowrie Exchange: working · 2026-12-10"');
    expect(svg).toContain('<title>Cowrie Exchange: working · 2026-12-10</title>');
    expect(svg).toContain('>Cowrie Exchange</text>');
    expect(svg).toContain('>working · 2026-12-10</text>');
  });

  it('sizes each segment as round(chars × 6.5) + 12', () => {
    const svg = render({ label: 'abcd', status: 'down', lastCheckedAt: null });

    // left "abcd": round(26) + 12 = 38. right "down": round(26) + 12 = 38.
    expect(svg).toContain('width="76"');
    expect(svg).toContain('<rect width="38" height="20" fill="#24292f"/>');
    expect(svg).toContain('<rect x="38" width="38" height="20" fill="#c62828"/>');
  });

  it.each([
    ['working', '#2e7d32'],
    ['degraded', '#b26a00'],
    ['down', '#c62828'],
    ['unknown', '#6b7280'],
  ] as const)('colours %s as %s', (status, colour) => {
    expect(render({ status })).toContain(`fill="${colour}"`);
  });

  it('shows just the status when there is no check date, or the date is unreadable', () => {
    expect(render({ lastCheckedAt: null })).toContain('>working</text>');
    expect(render({ lastCheckedAt: 'not a date' })).toContain('>working</text>');
  });

  it('escapes the label in both the text and the attributes', () => {
    const svg = render({ label: `A & B <x> "q" 'z'` });

    expect(svg).toContain('A &amp; B &lt;x&gt; &quot;q&quot; &apos;z&apos;');
    expect(svg).not.toContain('<x>');
    expect(svg).not.toContain('aria-label="A & B');
  });

  it('cuts a 40-character label to 24 characters with an ellipsis', () => {
    const svg = render({ label: 'x'.repeat(40) });

    expect(svg).toContain(`>${'x'.repeat(23)}…</text>`);
    expect(svg).not.toContain('x'.repeat(24));
  });

  it('leaves a label of exactly 24 characters alone', () => {
    expect(render({ label: 'y'.repeat(24) })).toContain(`>${'y'.repeat(24)}</text>`);
  });

  it('contains nothing that can run or load: no script, href, foreignObject or external reference', () => {
    for (const label of ['Cowrie', '<script>alert(1)</script>', 'javascript:alert(1)']) {
      const svg = render({ label });

      expect(svg).not.toContain('<script');
      expect(svg).not.toContain('href');
      expect(svg).not.toContain('foreignObject');
      expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
      expect(svg).not.toMatch(/\son[a-z]+=/i);
    }
  });
});
