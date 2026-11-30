'use client';

import { useEffect, useState } from 'react';
import { CORRIDORS } from '@/constants/anchors';
import { StandingOrderHistory } from '@/components/recurring/StandingOrderHistory';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { useWallet } from '@/contexts/WalletContext';
import { signIntent } from '@/lib/intent/sign';
import {
  RecurringApiError,
  buildControl,
  failureCode,
  fetchStandingOrder,
  forgetRecurringId,
  loadRecurringIds,
  sendControl,
  type StandingOrderView,
} from '@/lib/recurring/client';
import type { RecurringControl } from '@/lib/recurring/control';
import type { AuthorizationPhase } from '@/lib/recurring/due';
import type { StandingAuthorizationPeriod } from '@/types/recurring';

type ControlAction = RecurringControl['action'];

type Row = { id: string; order: StandingOrderView } | { id: string; order: null; error: string };

const PHASE_LABELS: Record<AuthorizationPhase, string> = {
  scheduled: 'Scheduled',
  due: 'Payment due',
  confirmed_this_period: 'Paid this period',
  unavailable: 'Unavailable',
  cap_reached: 'Cap reached this period',
  paused: 'Paused',
  cancelled: 'Cancelled',
  completed: 'Ended',
};

const PERIOD_UNITS: Record<StandingAuthorizationPeriod, string> = {
  daily: 'day',
  weekly: 'week',
  biweekly: 'two weeks',
  monthly: 'month',
};

const ACTION_LABELS: Record<ControlAction, string> = {
  pause: 'Pause',
  resume: 'Resume',
  cancel: 'Cancel',
};

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString();
}

function corridorLabel(order: StandingOrderView): string {
  const { corridorId, sourceAsset, destinationAsset } = order.terms;
  const corridor = CORRIDORS.find((c) => c.id === corridorId);
  const assets = `${sourceAsset} → ${destinationAsset}`;
  return corridor ? `${corridor.countryName} (${assets})` : assets;
}

async function loadRow(id: string): Promise<Row | null> {
  try {
    return { id, order: await fetchStandingOrder(id) };
  } catch (err) {
    // The server does not know this id (or no longer does): stop asking for it.
    if (err instanceof RecurringApiError && err.status === 404) {
      forgetRecurringId(id);
      return null;
    }
    return { id, order: null, error: failureCode(err) };
  }
}

function StandingOrderItem({ initial }: { initial: StandingOrderView }) {
  const { isConnected, publicKey } = useWallet();
  const [order, setOrder] = useState(initial);
  const [busy, setBusy] = useState<ControlAction | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { terms, status, state } = order;
  const ended = status === 'cancelled' || state.phase === 'completed';
  const isSender = isConnected && publicKey === terms.sender;
  const disabled = !isSender || busy !== null;

  async function run(action: ControlAction) {
    setBusy(action);
    setError(null);
    setConfirmingCancel(false);
    try {
      const control = buildControl(order, action);
      const { signature, publicKey: signer } = await signIntent(control);
      const result = await sendControl(order.id, { control, signature, publicKey: signer });
      setOrder((prev) => ({ ...prev, status: result.status, state: result.state }));
    } catch (err) {
      setError(failureCode(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="text-sm" data-testid="standing-order">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-primary-text">{corridorLabel(order)}</span>
        <span className="rounded-full bg-bg-sunken px-2 py-0.5 text-xs font-medium text-secondary-text">
          {PHASE_LABELS[state.phase]}
        </span>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-xs sm:grid-cols-4">
        <div>
          <dt className="text-fg-muted">Amount</dt>
          <dd className="text-primary-text">
            {terms.amount} {terms.sourceAsset}
          </dd>
        </div>
        <div>
          <dt className="text-fg-muted">Cap</dt>
          <dd className="text-primary-text">
            {terms.perPeriodCap} {terms.sourceAsset} per {PERIOD_UNITS[terms.period]}
          </dd>
        </div>
        <div>
          <dt className="text-fg-muted">Stops</dt>
          <dd className="text-primary-text">{formatDate(terms.stopAt)}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">Next due</dt>
          <dd className="text-primary-text">
            {state.phase === 'due' ? 'Now' : state.nextDueAt ? formatDate(state.nextDueAt) : '—'}
          </dd>
        </div>
      </dl>

      {state.phase === 'unavailable' && (
        <p className="mt-3 text-xs text-status-down">
          Withdrawal through the anchors you approved is switched off. Nothing is due. You can
          cancel this order.
        </p>
      )}

      {!ended && (
        <div className="mt-4 border-t border-border pt-3">
          {confirmingCancel ? (
            <div className="space-y-2">
              <p className="text-secondary-text">
                Cancel this standing order? This cannot be undone.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="danger"
                  disabled={disabled}
                  onClick={() => run('cancel')}
                >
                  Yes, cancel it
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setConfirmingCancel(false)}
                >
                  Keep it
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {status === 'active' && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => run('pause')}
                >
                  {busy === 'pause' ? 'Waiting for signature…' : ACTION_LABELS.pause}
                </Button>
              )}
              {status === 'paused' && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => run('resume')}
                >
                  {busy === 'resume' ? 'Waiting for signature…' : ACTION_LABELS.resume}
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                disabled={disabled}
                onClick={() => setConfirmingCancel(true)}
              >
                {busy === 'cancel' ? 'Waiting for signature…' : ACTION_LABELS.cancel}
              </Button>
            </div>
          )}
          {!isSender && (
            <p className="mt-2 text-xs text-fg-muted">
              Connect the wallet that signed this order to pause, resume or cancel it.
            </p>
          )}
        </div>
      )}

      <div className="mt-4">
        <StandingOrderHistory
          executions={order.executions}
          sourceAsset={terms.sourceAsset}
          destinationAsset={terms.destinationAsset}
        />
      </div>

      {error && (
        <p role="alert" className="mt-2 text-sm text-status-down">
          Could not update the standing order ({error}).
        </p>
      )}
    </Card>
  );
}

/**
 * The standing orders this browser created (REC010). Each stored id is looked
 * up on its own, because there is deliberately no lookup by wallet. An id the
 * server answers 404 for is forgotten.
 */
export function StandingOrderList() {
  const [rows, setRows] = useState<Row[] | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all(loadRecurringIds().map(loadRow)).then((results) => {
      if (active) setRows(results.filter((r): r is Row => r !== null));
    });
    return () => {
      active = false;
    };
  }, []);

  if (rows === null) {
    return <p className="text-sm text-fg-muted">Loading standing orders…</p>;
  }

  if (rows.length === 0) {
    return <p className="text-sm text-fg-muted">No standing orders in this browser yet.</p>;
  }

  return (
    <ul className="space-y-3">
      {rows.map((row) => (
        <li key={row.id}>
          {row.order ? (
            <StandingOrderItem initial={row.order} />
          ) : (
            <Card className="text-sm">
              <p className="text-status-down">Could not load a standing order ({row.error}).</p>
            </Card>
          )}
        </li>
      ))}
    </ul>
  );
}
