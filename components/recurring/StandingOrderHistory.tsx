import { ANCHORS } from '@/constants/anchors';
import type { StandingExecutionView } from '@/lib/recurring/client';
import type { ExecutionSettlement } from '@/types/recurring';
import type { OutcomeStatus } from '@/types/reputation';

const STELLAR_EXPERT_TX_BASE = 'https://stellar.expert/explorer/public/tx';

const OUTCOME_LABELS: Record<OutcomeStatus, string> = {
  completed: 'Settled',
  partial: 'Partially settled',
  refunded: 'Refunded',
  expired: 'Expired',
  error: 'Failed',
};

const OUTCOME_TONES: Record<OutcomeStatus, string> = {
  completed: 'text-status-up',
  partial: 'text-status-unknown',
  refunded: 'text-status-unknown',
  expired: 'text-status-down',
  error: 'text-status-down',
};

/** The settlement label for a confirmed cycle: "Pending" until an outcome is recorded. */
export function settlementLabel(settlement: ExecutionSettlement | null): string {
  return settlement ? OUTCOME_LABELS[settlement.outcome] : 'Pending';
}

function anchorName(anchorId: string): string {
  return ANCHORS.find((a) => a.id === anchorId)?.name ?? anchorId;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString();
}

function statusLabel(exec: StandingExecutionView): string {
  if (exec.status === 'confirmed') return 'Confirmed';
  return exec.rejectCode ? `Rejected (${exec.rejectCode})` : 'Rejected';
}

interface StandingOrderHistoryProps {
  executions: StandingExecutionView[];
  sourceAsset: string;
  destinationAsset: string;
}

/**
 * The collapsible payment history of one standing order (REC012): one row per
 * recorded cycle, newest first, with the settlement result once the outcome log
 * has it and a stellar.expert link for the payment.
 */
export function StandingOrderHistory({
  executions,
  sourceAsset,
  destinationAsset,
}: StandingOrderHistoryProps) {
  const rows = [...executions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return (
    <details className="rounded-xl border border-border px-4 py-3 text-sm">
      <summary className="cursor-pointer font-medium text-secondary-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none">
        History ({rows.length})
      </summary>
      {rows.length === 0 ? (
        <p className="mt-3 text-fg-muted">No payments recorded yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {rows.map((exec) => {
            const { settlement } = exec;
            const tone = settlement ? OUTCOME_TONES[settlement.outcome] : 'text-fg-muted';
            const txHash = settlement?.stellarTransactionId ?? null;
            return (
              <li
                key={exec.id}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"
              >
                <div className="min-w-0">
                  <p className="text-primary-text">
                    Cycle {exec.cycleNumber} · {exec.amount} {sourceAsset} via{' '}
                    {anchorName(exec.anchorId)}
                  </p>
                  <p className="text-xs text-fg-muted">
                    <time dateTime={exec.createdAt}>{formatDate(exec.createdAt)}</time> ·{' '}
                    {statusLabel(exec)}
                  </p>
                </div>
                {exec.status === 'confirmed' && (
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className={`font-medium ${tone}`}>{settlementLabel(settlement)}</span>
                    {settlement?.deliveredAmount && (
                      <span className="text-secondary-text">
                        {settlement.deliveredAmount} {destinationAsset} received
                      </span>
                    )}
                    {txHash && (
                      <a
                        href={`${STELLAR_EXPERT_TX_BASE}/${encodeURIComponent(txHash)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`View the cycle ${exec.cycleNumber} payment on stellar.expert`}
                        className="text-accent underline underline-offset-2 hover:opacity-80"
                      >
                        Transaction
                      </a>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}
