import { describe, it, expect, vi } from 'vitest';
import { diffStatus, emitStatusChanges } from '@/lib/webhooks/status-diff';
import { AnchorStatusChangedPayloadSchema } from '@/types/webhooks';

const at = Date.parse('2026-12-22T00:00:00.000Z');
const signal = (anchorId: string, status: 'ok' | 'down', uptimeRatio: number | null = 0.9876) => ({
  anchorId,
  status,
  uptimeRatio,
  checkedAtMs: at,
});

function deps(stored: unknown) {
  const calls: string[] = [];
  return {
    calls,
    getSnapshot: async () => (stored === null ? null : JSON.stringify(stored)),
    setSnapshot: vi.fn(async () => {
      calls.push('save');
    }),
    emit: vi.fn(() => {
      calls.push('emit');
    }),
  };
}

describe('anchor status changes', () => {
  it('reports only what moved, sorted, ignoring anchors that left', () => {
    expect(diffStatus({ a: 'ok', gone: 'ok' }, { b: 'ok', a: 'down' })).toEqual([
      { anchorId: 'a', from: 'ok', to: 'down' },
      { anchorId: 'b', from: null, to: 'ok' },
    ]);
  });

  it.each([null, { network: 'mainnet', statuses: { a: 'ok' } }])(
    'only stores a baseline for %j',
    async (stored) => {
      const d = deps(stored);
      await expect(emitStatusChanges([signal('a', 'down')], 'testnet', d)).resolves.toBe(0);
      expect(d.emit).not.toHaveBeenCalled();
      expect(d.setSnapshot).toHaveBeenCalledOnce();
    }
  );

  it('emits a valid event before saving, keeping absent anchors', async () => {
    const d = deps({ network: 'testnet', statuses: { a: 'ok', b: 'ok' } });
    await expect(emitStatusChanges([signal('a', 'down')], 'testnet', d)).resolves.toBe(1);

    const [kind, payload, options] = d.emit.mock.calls[0] as unknown as [
      string,
      unknown,
      { idempotencyKey: string },
    ];
    expect(kind).toBe('anchor.status_changed');
    expect(AnchorStatusChangedPayloadSchema.parse(payload).uptimeBps).toBe(9876);
    expect(options.idempotencyKey).toBe(
      'anchor.status_changed:testnet:a:down:2026-12-22T00:00:00.000Z'
    );
    expect(d.calls).toEqual(['emit', 'save']);
    expect(d.setSnapshot).toHaveBeenCalledWith(
      JSON.stringify({ network: 'testnet', statuses: { a: 'down', b: 'ok' } })
    );
  });
});
