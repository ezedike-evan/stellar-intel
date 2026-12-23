import { getStatusSnapshot, setStatusSnapshot } from '@/lib/api/shared-state';
import { emitWebhookEvent } from './emit';

export type RecordStatus = 'ok' | 'degraded' | 'down';

export interface StatusChange {
  anchorId: string;
  from: RecordStatus | null;
  to: RecordStatus;
}

/** The parts of the publisher's `ProbeSignals` an event is built from. */
export interface StatusSignal {
  anchorId: string;
  status: RecordStatus;
  uptimeRatio: number | null;
  checkedAtMs: number | null;
}

/** The anchors whose status differs, sorted by id. One missing from `next` is not a change. */
export function diffStatus(
  prev: Record<string, RecordStatus>,
  next: Record<string, RecordStatus>
): StatusChange[] {
  return Object.keys(next)
    .sort()
    .flatMap((anchorId) => {
      const from = prev[anchorId] ?? null;
      const to = next[anchorId]!;
      return from === to ? [] : [{ anchorId, from, to }];
    });
}

export interface StatusDiffDeps {
  getSnapshot?: () => Promise<string | null>;
  setSnapshot?: (json: string) => Promise<void>;
  emit?: typeof emitWebhookEvent;
}

function previous(json: string | null, network: string): Record<string, RecordStatus> | null {
  if (json === null) return null;
  try {
    const parsed = JSON.parse(json) as {
      network?: unknown;
      statuses?: Record<string, RecordStatus>;
    } | null;
    return parsed?.network === network && parsed.statuses ? parsed.statuses : null;
  } catch {
    return null;
  }
}

/**
 * Emits `anchor.status_changed` for each anchor whose status moved since the
 * last one notified, and returns how many. The first run on a network only
 * stores a baseline. The snapshot is written after the events are handed over,
 * so a failure re-sends them rather than losing them.
 */
export async function emitStatusChanges(
  signals: readonly StatusSignal[],
  network: string,
  deps: StatusDiffDeps = {}
): Promise<number> {
  const emit = deps.emit ?? emitWebhookEvent;
  const save = deps.setSnapshot ?? setStatusSnapshot;
  // With no uptime samples nothing is written on chain, so there is no status to report.
  const next: Record<string, RecordStatus> = Object.fromEntries(
    signals.filter((s) => s.uptimeRatio !== null).map((s) => [s.anchorId, s.status])
  );

  const prev = previous(await (deps.getSnapshot ?? getStatusSnapshot)(), network);
  if (prev === null) {
    await save(JSON.stringify({ network, statuses: next }));
    return 0;
  }

  const changes = diffStatus(prev, next);
  for (const change of changes) {
    const signal = signals.find((s) => s.anchorId === change.anchorId)!;
    const checkedAt = Number.isFinite(signal.checkedAtMs)
      ? new Date(signal.checkedAtMs!).toISOString()
      : null;
    emit(
      'anchor.status_changed',
      {
        ...change,
        uptimeBps:
          signal.uptimeRatio === null
            ? null
            : Math.round(Math.min(Math.max(signal.uptimeRatio, 0), 1) * 10_000),
        checkedAt,
        network,
      },
      {
        idempotencyKey: `anchor.status_changed:${network}:${change.anchorId}:${change.to}:${checkedAt ?? 'none'}`,
      }
    );
  }

  // An anchor absent this time keeps its last status.
  await save(JSON.stringify({ network, statuses: { ...prev, ...next } }));
  return changes.length;
}
