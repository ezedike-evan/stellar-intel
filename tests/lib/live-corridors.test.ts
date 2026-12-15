import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ANCHORS, VISIBLE_CORRIDORS } from '@/constants/anchors';
import { getLiveCorridors } from '@/lib/stellar/anchors';

// The ledger object is read by reference on every call, so tests rewrite its
// anchors in place to simulate a night's outages.
const ledger = vi.hoisted(() => ({
  thresholdNights: 3,
  updatedAt: '2026-01-01T00:00:00.000Z',
  anchors: {} as Record<string, { degraded: boolean }>,
}));
vi.mock('@/constants/anchor-health.json', () => ({ default: ledger }));

function degradeAllExcept(...ids: string[]) {
  ledger.anchors = Object.fromEntries(
    ANCHORS.map((a) => [a.id, { degraded: !ids.includes(a.id) }])
  );
}

describe('getLiveCorridors', () => {
  beforeEach(() => {
    ledger.anchors = {};
  });

  it('lists every visible corridor a working anchor serves, in registry order', () => {
    const live = getLiveCorridors().map((c) => c.id);
    const visible = VISIBLE_CORRIDORS.map((c) => c.id);
    expect(live.length).toBeGreaterThan(0);
    expect(live).toEqual(visible.filter((id) => live.includes(id)));
  });

  it('drops a corridor once every anchor serving it is degraded', () => {
    degradeAllExcept('latamex');
    const latamex = ANCHORS.find((a) => a.id === 'latamex');
    expect(latamex).toBeDefined();
    for (const c of getLiveCorridors()) {
      expect(latamex!.corridors).toContain(c.id);
    }
    expect(getLiveCorridors().some((c) => c.id === 'usdc-ngn')).toBe(false);
  });

  it('falls back to every visible corridor when no anchor is working', () => {
    degradeAllExcept();
    expect(getLiveCorridors()).toEqual(VISIBLE_CORRIDORS);
  });
});
