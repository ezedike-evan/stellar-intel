'use client';
import { Suspense, useState, useCallback, useEffect, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { TERMINAL_STATES } from '@/lib/stellar/sep24';
import {
  generateNonce,
  saveJwtToSession,
  loadJwtFromSession,
  clearJwtFromSession,
  buildTrackingSearch,
  parseTrackingParams,
} from '@/lib/session';
import { WalletButton } from '@/components/ui/WalletButton';
import { AmountInput } from '@/components/ui/AmountInput';
import { AssetSelector } from '@/components/ui/AssetSelector';
import { CorridorSelector } from '@/components/ui/CorridorSelector';
import { RateTable } from '@/components/offramp/RateTable';
import { RateTableHeader } from '@/components/offramp/RateTableHeader';
import { StatusTracker } from '@/components/offramp/StatusTracker';
import { DisclaimerBanner } from '@/components/offramp/DisclaimerBanner';
import { TrustBar } from '@/components/offramp/TrustBar';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { useAnchorRates, RATES_REFRESH_INTERVAL_MS } from '@/hooks/useAnchorRates';
import { useCountdown } from '@/hooks/useCountdown';
import { useWallet } from '@/contexts/WalletContext';
import { useWithdrawStatus, type OutcomeAppendContext } from '@/hooks/useWithdrawStatus';
import { useWalletBalance } from '@/hooks/useWalletBalance';
import { amountBucket, FUNNEL_EVENTS, TEMPLATE_EVENTS, trackFunnelEvent } from '@/lib/analytics';
import { TemplatePicker } from '@/components/templates/TemplatePicker';
import { TemplateManager } from '@/components/templates/TemplateManager';
import { useIntentTemplates } from '@/hooks/useIntentTemplates';
import type { IntentTemplate, IntentTemplateDraft } from '@/lib/templates/schema';
import { SaveTemplateForm } from '@/components/templates/SaveTemplateForm';
import { APP_CORRIDORS, DEFAULT_CORRIDOR_ID } from '@/constants/app-anchors';
import { APP_FREIGHTER_NETWORK } from '@/lib/stellar/app-network';
import { getCorridorAsset, getCorridorById } from '@/lib/stellar/anchors';
import { signIntent } from '@/lib/intent/sign';
import { quotedAllInRate } from '@/lib/stellar/realized-rate';
import type { Intent } from '@/lib/intent/hash';
import type { AnchorRate } from '@/types';
import { MIN_RECEIVE_TOLERANCE } from '@/lib/rate-ranking';
import type { OutcomeIntent } from '@/lib/reputation/schema';
import { flags } from '@/lib/flags';
import { rememberTrackedIntent } from '@/lib/refunds/local-history';
import { submitDispute } from '@/lib/reputation/dispute-client';
import { DisputeModal } from '@/components/offramp/DisputeModal';
import { DisputeStatusBadge } from '@/components/offramp/DisputeStatusBadge';
import { RefundAckCard } from '@/components/refunds/RefundAckCard';
import { DueRemindersBanner } from '@/components/recurring/DueRemindersBanner';
import {
  exceedsRemainingCap,
  filterRatesToAllowlist,
  parseRecurringParams,
  withRecurringFields,
  type RecurringOfframpContext,
} from '@/lib/recurring/offramp-mode';
import { fetchStandingOrder } from '@/lib/recurring/client';
import { useOptionalToastContext } from '@/contexts/ToastContext';

// Not needed until the user picks a rate to execute — split into its own
// chunk so it doesn't pad the initial /offramp bundle.
const ExecuteDrawer = dynamic(
  () => import('@/components/offramp/ExecuteDrawer').then((mod) => mod.ExecuteDrawer),
  { ssr: false }
);

const DEFAULT_AMOUNT = '100';
const VALID_CORRIDOR_IDS = new Set(APP_CORRIDORS.map((c) => c.id));
const POSITIVE_DECIMAL_RE = /^\d*\.?\d{0,7}$/;

function isValidAmountParam(value: string): boolean {
  const n = Number(value);
  return POSITIVE_DECIMAL_RE.test(value) && Number.isFinite(n) && n > 0;
}

function OfframpContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const initialCorridorParam = searchParams.get('corridor');
  const initialAmountParam = searchParams.get('amount');

  const [corridorId, setCorridorId] = useState(
    initialCorridorParam && VALID_CORRIDOR_IDS.has(initialCorridorParam)
      ? initialCorridorParam
      : DEFAULT_CORRIDOR_ID
  );
  const [amount, setAmount] = useState(
    initialAmountParam && isValidAmountParam(initialAmountParam)
      ? initialAmountParam
      : DEFAULT_AMOUNT
  );
  const [selectedRate, setSelectedRate] = useState<AnchorRate | null>(null);

  const [trackingTransactionId, setTrackingTransactionId] = useState<string | null>(null);
  const [trackingTransferServer, setTrackingTransferServer] = useState<string | null>(null);
  const [trackingJwt, setTrackingJwt] = useState<string | null>(null);
  const [trackingNonce, setTrackingNonce] = useState<string | null>(null);
  const [trackingAnchorHomeDomain, setTrackingAnchorHomeDomain] = useState<string | null>(null);
  const [disputeOpen, setDisputeOpen] = useState(false);

  // Quote context captured when execution starts, so the terminal outcome of a
  // real off-ramp can be written to the reputation log (#799). Public data only
  // — no key material ever crosses this boundary (see docs/NON_CUSTODY.md).
  const [outcomeContext, setOutcomeContext] = useState<OutcomeAppendContext | null>(null);

  const { isConnected, publicKey, network } = useWallet();

  // Standing-order mode (REC011), behind the recurringIntents flag: opened from a
  // due reminder, the page limits the table to the signed allowlist and the
  // remaining cap, and the outcome signature also confirms the cycle. Kept in
  // state because the tracking router.replace drops the query params.
  const [recurringCtx, setRecurringCtx] = useState<RecurringOfframpContext | null>(null);
  const toast = useOptionalToastContext();

  // Saved intent templates (TPL006), behind the intentTemplates flag. Applying
  // one fills the corridor and amount only: it never selects an anchor or
  // opens the drawer.
  const templatesEnabled =
    flags.intentTemplates && isConnected && !!publicKey && !trackingTransactionId;
  const templatesApi = useIntentTemplates(
    flags.intentTemplates && isConnected ? publicKey : null,
    'offramp'
  );
  const [managerOpen, setManagerOpen] = useState(false);
  const manageButtonRef = useRef<HTMLButtonElement>(null);
  // Offered after a completed off-ramp started in this page session (TPL008).
  const [templateDraft, setTemplateDraft] = useState<IntentTemplateDraft | null>(null);

  const handleApplyTemplate = (template: IntentTemplate) => {
    if (template.direction !== 'offramp' || !VALID_CORRIDOR_IDS.has(template.corridorId)) return;
    setCorridorId(template.corridorId);
    setAmount(template.amount);
    templatesApi.markUsed(template.id);
    trackFunnelEvent(TEMPLATE_EVENTS.templateApplied, {
      direction: 'offramp',
      corridor: template.corridorId,
      amount_bucket: amountBucket(template.amount),
    });
  };
  const { rates, anchorErrors, isLoading, error, mutate, refreshInflight, lastFetchedAt } =
    useAnchorRates(corridorId, amount);
  const { secondsRemaining, elapsedSeconds, prefersReducedMotion, progress, totalSeconds } =
    useCountdown(RATES_REFRESH_INTERVAL_MS, lastFetchedAt);
  // The asset is derived from the corridor so `?corridor=` stays the only URL
  // state and existing links keep working.
  const selectedAsset = getCorridorAsset(corridorId).code;
  const selectedCorridor = getCorridorById(corridorId);
  const { balance, isLoading: isBalanceLoading } = useWalletBalance(publicKey, {
    code: selectedCorridor.from,
    issuer: selectedCorridor.fromIssuer,
  });
  const recurringCapExceeded = recurringCtx
    ? exceedsRemainingCap(amount, recurringCtx.remainingCap)
    : false;
  const tableRates = useMemo(() => {
    if (!recurringCtx || !rates) return rates;
    if (recurringCapExceeded) return { ...rates, rates: [], pending: [] };
    return {
      ...rates,
      rates: filterRatesToAllowlist(rates.rates, recurringCtx.anchorAllowlist),
      pending: filterRatesToAllowlist(rates.pending ?? [], recurringCtx.anchorAllowlist),
    };
  }, [rates, recurringCtx, recurringCapExceeded]);
  const withdrawStatus = useWithdrawStatus(
    trackingTransferServer,
    trackingTransactionId,
    trackingJwt,
    outcomeContext ?? undefined
  );

  useEffect(() => {
    const params = parseTrackingParams(searchParams.toString());
    if (!params) return;
    const jwt = loadJwtFromSession(params.nonce);
    if (!jwt) return;
    setTrackingTransactionId(params.transactionId);
    setTrackingTransferServer(params.transferServer);
    setTrackingJwt(jwt);
    setTrackingNonce(params.nonce);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!flags.recurringIntents) return;
    const params = parseRecurringParams(searchParams.toString());
    if (!params) return;
    let active = true;
    fetchStandingOrder(params.authorizationId)
      .then((order) => {
        if (!active) return;
        const due = order.state.phase === 'due' ? order.state.due : null;
        setRecurringCtx(
          due
            ? {
                authorizationId: params.authorizationId,
                cycleNumber: params.cycleNumber,
                anchorAllowlist: order.terms.anchorAllowlist,
                remainingCap: due.remainingCap,
              }
            : null
        );
      })
      .catch(() => {
        if (active) setRecurringCtx(null);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Tracking params (tx/server/nonce) own the URL while a withdrawal is in
    // flight — don't clobber them with corridor/amount. Reading the raw
    // `tx` param (rather than the trackingTransactionId state) avoids a race
    // on first mount, where this effect can otherwise run before the
    // sibling effect above finishes restoring tracking state.
    if (trackingTransactionId || searchParams.get('tx')) return;
    const sp = new URLSearchParams();
    sp.set('corridor', corridorId);
    sp.set('amount', amount);
    router.replace(`?${sp.toString()}`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [corridorId, amount, trackingTransactionId]);

  const handleCorridorChange = useCallback(
    (nextCorridorId: string) => {
      if (nextCorridorId === corridorId) return;
      setCorridorId(nextCorridorId);
      trackFunnelEvent(FUNNEL_EVENTS.corridorSelected, {
        corridor: nextCorridorId,
        amount_bucket: amountBucket(amount),
      });
    },
    [corridorId, amount, setCorridorId]
  );

  const handleAssetChange = useCallback(
    (nextAsset: string) => {
      if (nextAsset === selectedAsset) return;
      const next = APP_CORRIDORS.find((c) => c.from === nextAsset);
      if (!next) return;
      setCorridorId(next.id);
      trackFunnelEvent(FUNNEL_EVENTS.corridorSelected, {
        corridor: next.id,
        amount_bucket: amountBucket(amount),
      });
    },
    [selectedAsset, amount, setCorridorId]
  );

  const handleSelectAnchor = useCallback((rate: AnchorRate) => {
    setSelectedRate(rate);
  }, []);

  const handleDrawerClose = useCallback(() => {
    setSelectedRate(null);
  }, []);

  // The floor the drawer enforces before payment. It is signed into the outcome intent so a
  // breach is judged against what the user agreed to, and survives the drawer closing.
  const minReceive = useMemo(
    () =>
      selectedRate?.totalReceived != null
        ? (selectedRate.totalReceived * (1 - MIN_RECEIVE_TOLERANCE)).toFixed(2)
        : undefined,
    [selectedRate]
  );

  const handleExecuteStarted = useCallback(
    (transactionId: string, transferServer: string, jwt: string, anchorHomeDomain: string) => {
      const nonce = generateNonce();
      saveJwtToSession(nonce, jwt);
      router.replace(`?${buildTrackingSearch({ transactionId, transferServer, nonce })}`);
      setTrackingTransactionId(transactionId);
      setTrackingTransferServer(transferServer);
      setTrackingJwt(jwt);
      setTrackingNonce(nonce);
      setTrackingAnchorHomeDomain(anchorHomeDomain);
      if (selectedRate) {
        setTemplateDraft({
          direction: 'offramp',
          corridorId: selectedRate.corridorId,
          amount,
          anchorId: selectedRate.anchorId,
        });
      }

      // Capture the quote so the terminal outcome of this real transaction is
      // logged to the reputation store (#799). A null exchangeRate can't be
      // quoted so it's skipped (the user can't execute against an unreachable
      // anchor).
      //
      // The append route only accepts outcomes signed by the sender, so the
      // intent — which binds the SEP-24 transaction id to this wallet, anchor
      // and corridor — is hashed and signed with Freighter here. If the user
      // declines the signature, the off-ramp itself is unaffected; its outcome
      // simply isn't recorded.
      if (selectedRate && selectedRate.exchangeRate !== null && publicKey) {
        const [sourceAsset = '', destinationAsset = ''] = selectedRate.corridorId.split('-');
        const baseIntent = {
          type: 'offramp-outcome' as const,
          sourceAsset: sourceAsset.toUpperCase(),
          destinationAsset: destinationAsset.toUpperCase(),
          amount,
          sender: publicKey,
          recipient: selectedRate.anchorId,
          anchorId: selectedRate.anchorId,
          corridor: selectedRate.corridorId,
          transactionId,
        };
        // With a floor, it is part of what the user signs; without one the intent, and so the
        // append body, is exactly what it was before.
        const outcomeIntent: OutcomeIntent | undefined =
          minReceive !== undefined ? { ...baseIntent, minReceive } : undefined;
        const outcome: Intent = outcomeIntent ?? baseIntent;
        // A standing-order cycle signs the same intent plus the order id and cycle, so the one
        // signature also confirms the cycle (REC009). The append route's strict outcomeIntent
        // cannot carry those fields, so the floor evidence is left off the append in that case.
        const ctx = recurringCtx;
        const intent: Intent = ctx ? withRecurringFields(outcome, ctx) : outcome;
        const appendOutcomeIntent = ctx ? undefined : outcomeIntent;
        const quote = {
          anchorId: selectedRate.anchorId,
          corridor: selectedRate.corridorId,
          // All-in basis (totalReceived / amount), so it is comparable with the
          // delivered rate the hook computes from amount_out / amount_in.
          quotedRate: quotedAllInRate(selectedRate, amount) ?? String(selectedRate.exchangeRate),
          quotedAmount: amount,
        };
        signIntent(intent)
          .then(({ intentHash, signature, publicKey: signer }) => {
            setOutcomeContext({
              ...quote,
              intentHash,
              signature,
              publicKey: signer,
              ...(appendOutcomeIntent
                ? { minReceive: appendOutcomeIntent.minReceive, outcomeIntent: appendOutcomeIntent }
                : {}),
            });
            if (ctx) {
              // Never blocks the off-ramp: a failure only surfaces as a toast.
              fetch(`/api/recurring/${encodeURIComponent(ctx.authorizationId)}/executions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ intent, signature, publicKey: signer }),
              })
                .then(async (res) => {
                  if (res.ok) return;
                  const body = (await res.json().catch(() => ({}))) as { code?: string };
                  toast?.addToast(
                    `Standing order payment not confirmed (${body.code ?? `HTTP ${res.status}`})`,
                    'error'
                  );
                })
                .catch(() => {
                  toast?.addToast('Standing order payment not confirmed (NETWORK_ERROR)', 'error');
                });
            }
            if (flags.refundGuarantees) {
              rememberTrackedIntent({
                intentHash,
                anchorId: quote.anchorId,
                corridor: quote.corridor,
                direction: 'withdraw',
                transactionId,
                startedAt: new Date().toISOString(),
              });
            }
          })
          .catch(() => {
            // Best-effort, like the append itself: an unsigned outcome would be
            // rejected by the server, so there is nothing to record.
          });
      }
    },
    [router, selectedRate, amount, publicKey, minReceive, recurringCtx, toast]
  );

  useEffect(() => {
    if (withdrawStatus.status && TERMINAL_STATES.has(withdrawStatus.status) && trackingNonce) {
      clearJwtFromSession(trackingNonce);
      router.replace(window.location.pathname);
    }
  }, [withdrawStatus.status, trackingNonce, router]);

  const rateTableRef = useRef<HTMLDivElement>(null);

  const [corridorAnnouncement, setCorridorAnnouncement] = useState('');
  const isFirstCorridorRenderRef = useRef(true);

  useEffect(() => {
    if (isFirstCorridorRenderRef.current) {
      isFirstCorridorRenderRef.current = false;
      return;
    }
    const [source, dest] = corridorId.split('-');
    setCorridorAnnouncement(
      `Showing ${source?.toUpperCase() ?? ''} to ${dest?.toUpperCase() ?? ''} rates. Loading...`
    );
  }, [corridorId]);

  const handleOffRampAnother = useCallback(() => {
    setTrackingTransactionId(null);
    setTrackingTransferServer(null);
    setTrackingJwt(null);
    setTrackingNonce(null);
    setTrackingAnchorHomeDomain(null);
    setOutcomeContext(null);
    setTemplateDraft(null);
    setRecurringCtx(null);
    rateTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  // Keyboard shortcuts: A focuses the asset selector, K focuses the
  // corridor selector, R refreshes rates.
  // Inactive while typing in a form control or while ExecuteDrawer is open.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (selectedRate !== null) return;

      const target = event.target as HTMLElement | null;
      const isEditable =
        !!target &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);
      if (isEditable) return;

      if (event.key === 'a' || event.key === 'A') {
        event.preventDefault();
        document.getElementById('asset-select')?.focus();
      } else if (event.key === 'k' || event.key === 'K') {
        event.preventDefault();
        document.getElementById('corridor-select')?.focus();
      } else if (event.key === 'r' || event.key === 'R') {
        event.preventDefault();
        void mutate();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mutate, selectedRate]);

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8">
      <div aria-live="assertive" className="sr-only">
        {corridorAnnouncement}
      </div>
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-primary-text">Off-ramp Comparator</h1>
          <p className="mt-1 text-sm text-fg-muted">
            Compare {selectedAsset} withdrawal rates across Stellar anchors in real time
          </p>
        </div>
        <WalletButton />
      </div>

      <DisclaimerBanner />

      {templatesEnabled && (
        <TemplatePicker
          templates={templatesApi.templates}
          visibleCorridorIds={VALID_CORRIDOR_IDS}
          onApply={handleApplyTemplate}
          onManage={() => setManagerOpen(true)}
          manageButtonRef={manageButtonRef}
        />
      )}
      <TemplateManager
        open={managerOpen}
        onClose={() => {
          setManagerOpen(false);
          manageButtonRef.current?.focus();
        }}
        api={templatesApi}
      />

      <div className="grid grid-cols-1 gap-4 rounded-xl border border-border bg-bg-sunken p-4 /50 sm:grid-cols-3">
        <AssetSelector
          value={selectedAsset}
          onChange={handleAssetChange}
          corridors={APP_CORRIDORS}
        />
        <CorridorSelector
          value={corridorId}
          onChange={handleCorridorChange}
          assetCode={selectedAsset}
        />
        <AmountInput
          value={amount}
          onChange={setAmount}
          balance={balance}
          isBalanceLoading={isBalanceLoading}
          corridorId={corridorId}
          assetCode={selectedAsset}
        />
      </div>

      {!isConnected && (
        <div className="rounded-xl border border-status-unknown/40 bg-bg-sunken px-4 py-3 text-sm text-status-unknown /40">
          Connect your Freighter wallet to execute an off-ramp.
        </div>
      )}

      <TrustBar lastFetchedAt={lastFetchedAt} />

      {flags.recurringIntents && <DueRemindersBanner />}

      {recurringCtx && (
        <div className="rounded-xl border border-border bg-bg-sunken px-4 py-3 text-sm text-primary-text">
          Standing order payment, cycle {recurringCtx.cycleNumber}
          <span className="block text-xs text-fg-muted">
            Only the anchors you approved are shown. Up to {recurringCtx.remainingCap}{' '}
            {selectedAsset} can be sent this period.
          </span>
        </div>
      )}

      {recurringCtx && recurringCapExceeded && (
        <div
          role="alert"
          className="rounded-xl border border-status-down/40 bg-bg-sunken px-4 py-3 text-sm text-status-down"
        >
          {amount} {selectedAsset} is more than the {recurringCtx.remainingCap} {selectedAsset} left
          on this standing order for this period. Lower the amount to continue.
        </div>
      )}

      <div ref={rateTableRef}>
        <RateTableHeader
          respondingCount={rates?.rates.length ?? 0}
          totalCount={
            (rates?.rates.length ?? 0) + anchorErrors.length + (rates?.pending?.length ?? 0)
          }
          lastFetchedAt={lastFetchedAt}
          secondsRemaining={secondsRemaining}
          elapsedSeconds={elapsedSeconds}
          prefersReducedMotion={prefersReducedMotion}
          progress={progress}
          totalSeconds={totalSeconds}
          refreshInflight={refreshInflight}
          onRefresh={() => mutate()}
        />
        <ErrorBoundary
          resetKeys={[corridorId, amount]}
          fallback={({ resetErrorBoundary }) => (
            <div className="rounded-xl border border-status-down/40 bg-bg-sunken px-4 py-8 text-center /40">
              <p className="mb-3 text-sm text-status-down">Rate table encountered an error.</p>
              <button
                onClick={resetErrorBoundary}
                className="text-xs font-medium text-accent underline hover:text-accent dark:text-accent"
              >
                Retry
              </button>
            </div>
          )}
        >
          <RateTable
            rates={tableRates}
            anchorErrors={anchorErrors}
            isLoading={isLoading}
            refreshInflight={refreshInflight}
            error={error}
            onSelectAnchor={handleSelectAnchor}
            executeDisabled={network !== APP_FREIGHTER_NETWORK}
            onRefresh={() => mutate()}
          />
        </ErrorBoundary>
      </div>

      {trackingTransactionId && (
        <>
          <StatusTracker
            transactionId={trackingTransactionId}
            {...(trackingAnchorHomeDomain ? { anchorHomeDomain: trackingAnchorHomeDomain } : {})}
            status={withdrawStatus.status}
            amountIn={withdrawStatus.amountIn}
            amountInAsset={withdrawStatus.amountInAsset}
            amountOut={withdrawStatus.amountOut}
            amountOutAsset={withdrawStatus.amountOutAsset}
            amountFee={withdrawStatus.amountFee}
            currencyCode={corridorId.split('-')[1]?.toUpperCase() ?? 'USD'}
            stellarTransactionId={withdrawStatus.stellarTransactionId}
            externalTransactionId={withdrawStatus.externalTransactionId}
            refunds={withdrawStatus.refunds}
            isLoading={withdrawStatus.isLoading}
            error={withdrawStatus.error}
            attemptCount={withdrawStatus.attemptCount}
            minReceive={outcomeContext?.minReceive}
            breachRecordUrl={
              outcomeContext ? `/api/v1/slippage-breaches/${outcomeContext.intentHash}` : undefined
            }
            onAdjust={handleOffRampAnother}
            {...(flags.disputeLadder && outcomeContext
              ? { onDisputeOpen: () => setDisputeOpen(true) }
              : {})}
          />
          {flags.disputeLadder && outcomeContext && (
            <DisputeStatusBadge intentHash={outcomeContext.intentHash} />
          )}
          {flags.intentTemplates &&
            publicKey &&
            templateDraft &&
            withdrawStatus.status === 'completed' && (
              <SaveTemplateForm
                draft={templateDraft}
                onSave={templatesApi.save}
                onDismiss={() => setTemplateDraft(null)}
              />
            )}
        </>
      )}

      {flags.refundGuarantees &&
        outcomeContext &&
        trackingTransactionId &&
        (withdrawStatus.status === 'refunded' ||
          withdrawStatus.status === 'error' ||
          withdrawStatus.status === 'expired') && (
          <RefundAckCard
            intentHash={outcomeContext.intentHash}
            anchorId={outcomeContext.anchorId}
            account={outcomeContext.publicKey}
            refunds={withdrawStatus.refunds}
            assetLabel="USDC"
          />
        )}

      {disputeOpen &&
        flags.disputeLadder &&
        outcomeContext &&
        withdrawStatus.status &&
        trackingTransactionId && (
          <DisputeModal
            transactionId={trackingTransactionId}
            status={withdrawStatus.status}
            onClose={() => setDisputeOpen(false)}
            onSubmit={async ({ category, notes }) => {
              return submitDispute({
                intentHash: outcomeContext.intentHash,
                publicKey: outcomeContext.publicKey,
                signature: outcomeContext.signature,
                anchorId: outcomeContext.anchorId,
                category,
                notes,
              });
            }}
          />
        )}

      <ExecuteDrawer
        rate={selectedRate}
        amount={amount}
        minReceive={minReceive}
        publicKey={publicKey ?? ''}
        onClose={handleDrawerClose}
        onExecuteStarted={handleExecuteStarted}
      />
    </div>
  );
}

export default function OfframpPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-4xl space-y-6 px-4 py-8" />}>
      <OfframpContent />
    </Suspense>
  );
}
