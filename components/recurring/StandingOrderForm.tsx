'use client';

import { useId, useState, type FormEvent } from 'react';
import { ANCHORS } from '@/constants/anchors';
import { DEFAULT_CORRIDOR_ID } from '@/constants/app-anchors';
import { AmountInput } from '@/components/ui/AmountInput';
import { Button } from '@/components/ui/Button';
import { CorridorSelector } from '@/components/ui/CorridorSelector';
import { useWallet } from '@/contexts/WalletContext';
import { registeredAnchorsForCorridor } from '@/lib/intent/anchor-accounts';
import { signIntent } from '@/lib/intent/sign';
import { AMOUNT_7DP_PATTERN } from '@/lib/patterns';
import {
  STOP_DATE_MAX_DAYS,
  buildTerms,
  corridorAssets,
  createStandingOrder,
  failureCode,
  saveRecurringId,
  stopDateBounds,
  stopDateToIso,
} from '@/lib/recurring/client';
import {
  STANDING_AUTHORIZATION_PERIODS,
  type StandingAuthorizationPeriod,
} from '@/types/recurring';

const PERIOD_LABELS: Record<StandingAuthorizationPeriod, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  biweekly: 'Every two weeks',
  monthly: 'Monthly',
};

const FIELD_CLASS =
  'w-full rounded-lg border border-control-border bg-bg-subtle px-3 py-2.5 text-sm text-primary-text focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20';
const LABEL_CLASS = 'mb-1.5 block text-sm font-medium text-secondary-text';
const HINT_CLASS = 'mt-1 text-xs text-fg-muted';

function anchorName(anchorId: string): string {
  return ANCHORS.find((a) => a.id === anchorId)?.name ?? anchorId;
}

function isPositiveAmount(value: string): boolean {
  return AMOUNT_7DP_PATTERN.test(value) && Number(value) > 0;
}

interface StandingOrderFormProps {
  /** Called with the new order's id once the server has stored it. */
  onCreated: (id: string) => void;
}

/**
 * Sets up a standing order (REC010): the sender picks the corridor, amount, cap
 * per period, period, stop date and allowed anchors, signs the terms once in
 * Freighter, and the signed terms are stored by POST /api/recurring.
 */
export function StandingOrderForm({ onCreated }: StandingOrderFormProps) {
  const { isConnected, publicKey } = useWallet();
  const ids = useId();

  const [corridorId, setCorridorId] = useState(DEFAULT_CORRIDOR_ID);
  const [amount, setAmount] = useState('');
  // The cap follows the amount until the user edits it.
  const [capInput, setCapInput] = useState<string | null>(null);
  const [period, setPeriod] = useState<StandingAuthorizationPeriod>('monthly');
  const [stopDate, setStopDate] = useState('');
  const [selectedAnchors, setSelectedAnchors] = useState<string[]>([]);
  const [bounds] = useState(() => stopDateBounds());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdNotice, setCreatedNotice] = useState(false);

  const { sourceAsset } = corridorAssets(corridorId);
  const corridorAnchors = registeredAnchorsForCorridor(corridorId);
  const anchorAllowlist = corridorAnchors.filter((id) => selectedAnchors.includes(id));
  const perPeriodCap = capInput ?? amount;

  const walletReady = isConnected && publicKey !== null;
  const amountValid = isPositiveAmount(amount);
  const capValid = isPositiveAmount(perPeriodCap) && Number(perPeriodCap) >= Number(amount);
  const stopValid = stopDate !== '' && stopDate >= bounds.min && stopDate <= bounds.max;
  const anchorsValid = anchorAllowlist.length > 0;
  const canSubmit = walletReady && amountValid && capValid && stopValid && anchorsValid;

  function handleCorridorChange(next: string) {
    setCorridorId(next);
    const served = registeredAnchorsForCorridor(next);
    setSelectedAnchors((prev) => prev.filter((id) => served.includes(id)));
  }

  function toggleAnchor(anchorId: string, checked: boolean) {
    setSelectedAnchors((prev) =>
      checked
        ? [...prev.filter((id) => id !== anchorId), anchorId]
        : prev.filter((id) => id !== anchorId)
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || submitting || publicKey === null) return;

    setSubmitting(true);
    setError(null);
    setCreatedNotice(false);
    try {
      const terms = buildTerms({
        sender: publicKey,
        corridorId,
        amount,
        perPeriodCap,
        period,
        stopAt: stopDateToIso(stopDate),
        anchorAllowlist,
      });
      const { intentHash, signature, publicKey: signer } = await signIntent(terms);
      const { id } = await createStandingOrder({
        terms,
        termsHash: intentHash,
        signature,
        publicKey: signer,
      });
      saveRecurringId(id);
      setAmount('');
      setCapInput(null);
      setStopDate('');
      setSelectedAnchors([]);
      setCreatedNotice(true);
      onCreated(id);
    } catch (err) {
      setError(failureCode(err));
    } finally {
      setSubmitting(false);
    }
  }

  const capId = `${ids}-cap`;
  const periodId = `${ids}-period`;
  const stopId = `${ids}-stop`;
  const anchorsHintId = `${ids}-anchors-hint`;

  return (
    <form onSubmit={handleSubmit} aria-label="New standing order" className="space-y-5" noValidate>
      <fieldset disabled={submitting} className="space-y-5">
        <CorridorSelector value={corridorId} onChange={handleCorridorChange} />

        <AmountInput
          value={amount}
          onChange={setAmount}
          corridorId={corridorId}
          assetCode={sourceAsset}
        />

        <div>
          <label htmlFor={capId} className={LABEL_CLASS}>
            Cap per period ({sourceAsset})
          </label>
          <input
            id={capId}
            type="text"
            inputMode="decimal"
            value={perPeriodCap}
            onChange={(e) => setCapInput(e.target.value)}
            aria-invalid={perPeriodCap !== '' && !capValid}
            aria-describedby={`${capId}-hint`}
            className={FIELD_CLASS}
          />
          <p id={`${capId}-hint`} className={HINT_CLASS}>
            {perPeriodCap !== '' && !capValid
              ? 'The cap must be a positive number no smaller than the amount.'
              : 'The most that can be paid in one period. It starts at the amount.'}
          </p>
        </div>

        <div>
          <label htmlFor={periodId} className={LABEL_CLASS}>
            Repeats
          </label>
          <select
            id={periodId}
            value={period}
            onChange={(e) => setPeriod(e.target.value as StandingAuthorizationPeriod)}
            className={FIELD_CLASS}
          >
            {STANDING_AUTHORIZATION_PERIODS.map((p) => (
              <option key={p} value={p}>
                {PERIOD_LABELS[p]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={stopId} className={LABEL_CLASS}>
            Stop date
          </label>
          <input
            id={stopId}
            type="date"
            value={stopDate}
            min={bounds.min}
            max={bounds.max}
            onChange={(e) => setStopDate(e.target.value)}
            aria-describedby={`${stopId}-hint`}
            className={FIELD_CLASS}
          />
          <p id={`${stopId}-hint`} className={HINT_CLASS}>
            No payment is due on or after this date. At most {STOP_DATE_MAX_DAYS} days ahead.
          </p>
        </div>

        <fieldset aria-describedby={anchorsHintId}>
          <legend className={LABEL_CLASS}>Allowed anchors</legend>
          {corridorAnchors.length === 0 ? (
            <p className="text-sm text-secondary-text">No anchor serves this corridor yet.</p>
          ) : (
            <ul className="space-y-2">
              {corridorAnchors.map((anchorId) => (
                <li key={anchorId}>
                  <label className="flex items-center gap-2 text-sm text-primary-text">
                    <input
                      type="checkbox"
                      checked={selectedAnchors.includes(anchorId)}
                      onChange={(e) => toggleAnchor(anchorId, e.target.checked)}
                      className="h-4 w-4 rounded border-control-border"
                    />
                    {anchorName(anchorId)}
                  </label>
                </li>
              ))}
            </ul>
          )}
          <p id={anchorsHintId} className={HINT_CLASS}>
            Pick at least one. Only these anchors are offered when a payment is due.
          </p>
        </fieldset>
      </fieldset>

      {error && (
        <p role="alert" className="text-sm text-status-down">
          Could not create the standing order ({error}).
        </p>
      )}
      {createdNotice && !error && (
        <p role="status" className="text-sm text-secondary-text">
          Standing order created. It is listed below.
        </p>
      )}

      <div className="space-y-2">
        <Button type="submit" disabled={!canSubmit || submitting} className="w-full">
          {submitting ? 'Waiting for signature…' : 'Sign and create standing order'}
        </Button>
        {!walletReady && (
          <p className="text-xs text-fg-muted">Connect your wallet to set up a standing order.</p>
        )}
      </div>
    </form>
  );
}
