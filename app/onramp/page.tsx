'use client';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { WalletButton } from '@/components/ui/WalletButton';
import { CorridorSelector } from '@/components/ui/CorridorSelector';
import { DisclaimerBanner } from '@/components/offramp/DisclaimerBanner';
import { TemplatePicker } from '@/components/templates/TemplatePicker';
import { TemplateManager } from '@/components/templates/TemplateManager';
import { DepositRateTable } from '@/components/onramp/DepositRateTable';
import { DepositStatusTracker } from '@/components/onramp/DepositStatusTracker';
import { useWallet } from '@/contexts/WalletContext';
import { useDepositRates } from '@/hooks/useDepositRates';
import { useIntentTemplates } from '@/hooks/useIntentTemplates';
import { useTransferStatus, type OutcomeAppendContext } from '@/hooks/useWithdrawStatus';
import { APP_CORRIDORS, DEFAULT_CORRIDOR_ID } from '@/constants/app-anchors';
import { APP_FREIGHTER_NETWORK, walletNetworkError } from '@/lib/stellar/app-network';
import { getCorridorById } from '@/lib/stellar/anchors';
import {
  ONRAMP_FUNNEL_EVENTS,
  TEMPLATE_EVENTS,
  amountBucket,
  trackFunnelEvent,
} from '@/lib/analytics';
import { signIntent } from '@/lib/intent/sign';
import type { IntentTemplate, IntentTemplateDraft } from '@/lib/templates/schema';
import { SaveTemplateForm } from '@/components/templates/SaveTemplateForm';
import {
  buildTrackingSearch,
  clearJwtFromSession,
  generateNonce,
  loadJwtFromSession,
  parseTrackingParams,
  saveJwtToSession,
} from '@/lib/session';
import { TERMINAL_STATES } from '@/lib/stellar/sep24';
import type { OnrampIntent } from '@/types/intent';
import type { DepositRate } from '@/types';
import { flags } from '@/lib/flags';
import { rememberTrackedIntent } from '@/lib/refunds/local-history';
import { RefundAckCard } from '@/components/refunds/RefundAckCard';

// Only needed once the user picks a row, so it stays out of the initial bundle.
const DepositDrawer = dynamic(
  () => import('@/components/onramp/DepositDrawer').then((mod) => mod.DepositDrawer),
  { ssr: false }
);

/**
 * /onramp — deposit comparator: compare estimates across anchors, start the
 * interactive SEP-24 deposit in a drawer, and track it to completion.
 *
 * Tracking reuses `useTransferStatus`: SEP-24 serves deposit and withdraw
 * transactions from the same /transaction endpoint with the same statuses. Once
 * a deposit starts, the wallet-signed onramp intent is attached so its terminal
 * outcome is recorded through the attested append path with direction 'deposit'.
 *
 * A deposit can take hours while the user sends fiat, so tracking survives a
 * reload or a return from the anchor: the SEP-10 JWT is kept in sessionStorage
 * under a nonce, and `tx`/`server`/`nonce` in the URL point back at it. They are
 * cleared once the transaction reaches a terminal status.
 */

const DEFAULT_AMOUNT = '100';
const VALID_CORRIDOR_IDS = new Set(APP_CORRIDORS.map((c) => c.id));
const POSITIVE_DECIMAL_RE = /^\d*\.?\d{0,7}$/;

function isValidAmountParam(value: string): boolean {
  const n = Number(value);
  return POSITIVE_DECIMAL_RE.test(value) && Number.isFinite(n) && n > 0;
}

/** `stellar:CODE:ISSUER` / `stellar:native` → the asset's code. */
function assetCodeOf(assetId: string): string {
  if (assetId === 'stellar:native') return 'XLM';
  return assetId.split(':')[1] ?? '';
}

function OnrampContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const initialCorridorParam = searchParams.get('corridor');
  const initialAmountParam = searchParams.get('amount');
  const initialAssetParam = searchParams.get('asset');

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
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(initialAssetParam);
  const [selectedRate, setSelectedRate] = useState<DepositRate | null>(null);
  // Offered after a completed deposit started in this page session (TPL009).
  const [templateDraft, setTemplateDraft] = useState<IntentTemplateDraft | null>(null);

  const [trackingTransactionId, setTrackingTransactionId] = useState<string | null>(null);
  const [trackingTransferServer, setTrackingTransferServer] = useState<string | null>(null);
  const [trackingJwt, setTrackingJwt] = useState<string | null>(null);
  const [trackingNonce, setTrackingNonce] = useState<string | null>(null);
  const [trackingAnchorHomeDomain, setTrackingAnchorHomeDomain] = useState<string | null>(null);

  // Quote context captured when the deposit starts, so the terminal outcome is
  // written through the attested append path with direction: 'deposit'. Public
  // data only: no key material ever crosses this boundary.
  const [outcomeContext, setOutcomeContext] = useState<OutcomeAppendContext | null>(null);

  const { isConnected, publicKey, network } = useWallet();
  const corridor = getCorridorById(corridorId);

  const templatesEnabled =
    flags.intentTemplates && isConnected && !!publicKey && !trackingTransactionId;
  const templatesApi = useIntentTemplates(
    flags.intentTemplates && isConnected ? publicKey : null,
    'onramp'
  );
  const [managerOpen, setManagerOpen] = useState(false);
  const manageButtonRef = useRef<HTMLButtonElement>(null);

  const handleApplyTemplate = useCallback(
    (t: IntentTemplate) => {
      if (t.direction !== 'onramp' || !VALID_CORRIDOR_IDS.has(t.corridorId)) return;
      setCorridorId(t.corridorId);
      setAmount(t.amount);
      setSelectedAssetId(t.assetId ?? null);
      templatesApi.markUsed(t.id);
      trackFunnelEvent(TEMPLATE_EVENTS.templateApplied, {
        direction: 'onramp',
        corridor: t.corridorId,
        amount_bucket: amountBucket(parseFloat(t.amount)),
      });
    },
    [templatesApi, setCorridorId, setAmount, setSelectedAssetId]
  );
  const {
    rates: comparison,
    anchorErrors,
    isLoading,
    error,
    mutate,
  } = useDepositRates(corridorId, amount);

  const depositStatus = useTransferStatus(
    trackingTransferServer,
    trackingTransactionId,
    trackingJwt,
    outcomeContext ?? undefined
  );

  // The distinct assets in the current comparison, for the asset selector.
  const assetIds = useMemo(
    () => [...new Set((comparison?.rates ?? []).map((r) => r.asset))],
    [comparison]
  );
  const activeAssetId =
    selectedAssetId && assetIds.includes(selectedAssetId) ? selectedAssetId : (assetIds[0] ?? null);
  const visibleComparison = useMemo(
    () =>
      comparison && {
        ...comparison,
        rates: comparison.rates.filter((r) => activeAssetId === null || r.asset === activeAssetId),
      },
    [comparison, activeAssetId]
  );

  // Restore tracking after a reload or a redirect back from the anchor. Without
  // the JWT in this tab's session there is nothing to poll with, so the page
  // renders no tracker rather than one that can only fail.
  useEffect(() => {
    const params = parseTrackingParams(searchParams.toString());
    if (!params) return;
    const jwt = loadJwtFromSession(params.nonce);
    if (!jwt) return;
    setTrackingTransactionId(params.transactionId);
    setTrackingTransferServer(params.transferServer);
    setTrackingJwt(jwt);
    setTrackingNonce(params.nonce);
    // Mount only: later URL changes are this page's own writes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Tracking params own the URL while a deposit is in flight, so don't clobber
    // them with corridor/amount. Reading the raw `tx` param, not the state, avoids
    // a race on first mount where this runs before the restore effect above lands.
    if (trackingTransactionId || searchParams.get('tx')) return;
    const sp = new URLSearchParams();
    sp.set('corridor', corridorId);
    sp.set('amount', amount);
    if (activeAssetId) sp.set('asset', activeAssetId);
    router.replace(`?${sp.toString()}`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [corridorId, amount, activeAssetId, trackingTransactionId]);

  // Estimates were shown for a corridor: once per corridor, not per refresh.
  const viewedCorridorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!comparison || comparison.rates.length === 0) return;
    if (viewedCorridorRef.current === comparison.corridorId) return;
    viewedCorridorRef.current = comparison.corridorId;
    trackFunnelEvent(ONRAMP_FUNNEL_EVENTS.onrampRateTableViewed, {
      direction: 'onramp',
      corridor: comparison.corridorId,
      amount_bucket: amountBucket(amount),
    });
    // The bucket of the amount typed at that moment is enough; re-typing is not a new view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comparison]);

  // How the deposit ended: once per transaction. Anything terminal but `completed`
  // is a failure, named by its status (a fixed vocabulary, never free text).
  const endedRef = useRef<string | null>(null);
  useEffect(() => {
    const status = depositStatus.status;
    if (!status || !trackingTransactionId || !TERMINAL_STATES.has(status)) return;
    if (endedRef.current === trackingTransactionId) return;
    endedRef.current = trackingTransactionId;
    const props = {
      direction: 'onramp' as const,
      corridor: corridorId,
      amount_bucket: amountBucket(amount),
    };
    if (status === 'completed') {
      trackFunnelEvent(ONRAMP_FUNNEL_EVENTS.onrampDepositCompleted, props);
    } else {
      trackFunnelEvent(ONRAMP_FUNNEL_EVENTS.onrampDepositFailed, { ...props, error_class: status });
    }
    // Fires on the status reaching a terminal state, not on later edits to the inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depositStatus.status, trackingTransactionId]);

  useEffect(() => {
    if (depositStatus.status && TERMINAL_STATES.has(depositStatus.status) && trackingNonce) {
      clearJwtFromSession(trackingNonce);
      router.replace(window.location.pathname);
    }
  }, [depositStatus.status, trackingNonce, router]);

  const handleAmountChange = useCallback((value: string) => {
    if (value === '' || POSITIVE_DECIMAL_RE.test(value)) setAmount(value);
  }, []);

  const depositDisabled = !isConnected || network !== APP_FREIGHTER_NETWORK;

  /**
   * Once the anchor session exists, bind this deposit to the wallet by signing the
   * onramp intent with Freighter. A declined signature (SIGN_REJECTED) must not
   * lose the deposit: it is still tracked, but no outcome context is set (the
   * append route rejects unsigned outcomes) and no error is surfaced, exactly as
   * /offramp does.
   */
  const recordOutcomeIntent = useCallback(
    async (row: DepositRate, transactionId: string) => {
      if (row.exchangeRate === null || !publicKey) return;

      const intent: OnrampIntent = {
        type: 'onramp',
        sourceAsset: corridor.to,
        destinationAsset: assetCodeOf(row.asset),
        amount,
        sender: publicKey,
        destination: publicKey,
        depositMethod: 'bank_transfer',
      };
      // `recipient` + `transactionId` bind the hash to this anchor session,
      // mirroring the off-ramp outcome intent.
      const hashedIntent = { ...intent, recipient: row.anchorId, transactionId };
      const quote = {
        anchorId: row.anchorId,
        corridor: corridorId,
        quotedRate: row.exchangeRate.toFixed(10).replace(/\.?0+$/, ''),
        quotedAmount: amount,
        direction: 'deposit' as const,
      };

      try {
        const { intentHash, signature, publicKey: signer } = await signIntent(hashedIntent);
        setOutcomeContext({ ...quote, intentHash, signature, publicKey: signer });
        if (flags.refundGuarantees) {
          rememberTrackedIntent({
            intentHash,
            anchorId: quote.anchorId,
            corridor: quote.corridor,
            direction: 'deposit',
            transactionId,
            startedAt: new Date().toISOString(),
          });
        }
      } catch {
        // A declined or failed signature is best-effort, like the off-ramp page:
        // the deposit itself proceeds, its outcome simply isn't recorded.
      }
    },
    [amount, corridor.to, corridorId, publicKey]
  );

  const handleDepositStarted = useCallback(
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
        void recordOutcomeIntent(selectedRate, transactionId);
        // No depositMethod: the page always uses bank_transfer.
        setTemplateDraft({
          direction: 'onramp',
          corridorId,
          amount,
          anchorId: selectedRate.anchorId,
          assetId: selectedRate.asset,
        });
      }
    },
    [router, selectedRate, recordOutcomeIntent, corridorId, amount]
  );

  const handleStartAnother = useCallback(() => {
    if (trackingNonce) clearJwtFromSession(trackingNonce);
    setTrackingTransactionId(null);
    setTrackingTransferServer(null);
    setTrackingJwt(null);
    setTrackingNonce(null);
    setTrackingAnchorHomeDomain(null);
    setOutcomeContext(null);
    setTemplateDraft(null);
  }, [trackingNonce]);

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-primary-text text-2xl font-bold">On-ramp Comparator</h1>
          <p className="text-fg-muted mt-1 text-sm">
            Compare deposit estimates across Stellar anchors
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

      <div className="border-border bg-bg-sunken grid grid-cols-1 gap-4 rounded-xl border p-4 sm:grid-cols-3">
        <CorridorSelector value={corridorId} onChange={setCorridorId} assetCode={corridor.from} />
        <div>
          <label htmlFor="deposit-amount" className="text-fg-muted mb-1 block text-xs font-medium">
            Amount ({corridor.to})
          </label>
          <input
            id="deposit-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => handleAmountChange(e.target.value)}
            className="border-border bg-bg-base text-primary-text focus-visible:ring-accent w-full rounded-lg border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:outline-none"
          />
        </div>
        {assetIds.length > 0 && (
          <div>
            <label htmlFor="deposit-asset" className="text-fg-muted mb-1 block text-xs font-medium">
              Receive asset
            </label>
            <select
              id="deposit-asset"
              value={activeAssetId ?? ''}
              onChange={(e) => setSelectedAssetId(e.target.value)}
              className="border-border bg-bg-base text-primary-text focus-visible:ring-accent w-full rounded-lg border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:outline-none"
            >
              {assetIds.map((id) => (
                <option key={id} value={id}>
                  {assetCodeOf(id)}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {!isConnected && (
        <div className="border-status-unknown/40 bg-bg-sunken text-status-unknown rounded-xl border px-4 py-3 text-sm">
          Connect your Freighter wallet to deposit.
        </div>
      )}
      {isConnected && network !== APP_FREIGHTER_NETWORK && (
        <div className="border-status-unknown/40 bg-bg-sunken text-status-unknown rounded-xl border px-4 py-3 text-sm">
          {walletNetworkError(network)} to deposit.
        </div>
      )}

      <DepositRateTable
        rates={visibleComparison}
        anchorErrors={anchorErrors}
        isLoading={isLoading}
        error={error}
        fiatCode={corridor.to}
        onSelectAnchor={setSelectedRate}
        executeDisabled={depositDisabled}
        onRefresh={() => void mutate()}
      />

      {trackingTransactionId && (
        <DepositStatusTracker
          transactionId={trackingTransactionId}
          {...(trackingAnchorHomeDomain ? { anchorHomeDomain: trackingAnchorHomeDomain } : {})}
          status={depositStatus.status}
          amountIn={depositStatus.amountIn}
          amountInAsset={depositStatus.amountInAsset}
          amountOut={depositStatus.amountOut}
          amountOutAsset={depositStatus.amountOutAsset}
          amountFee={depositStatus.amountFee}
          instructions={depositStatus.instructions}
          moreInfoUrl={depositStatus.moreInfoUrl}
          message={depositStatus.message}
          claimableBalanceId={depositStatus.claimableBalanceId}
          stellarTransactionId={depositStatus.stellarTransactionId}
          isLoading={depositStatus.isLoading}
          error={depositStatus.error}
          onStartAnother={handleStartAnother}
        />
      )}

      {flags.intentTemplates &&
        publicKey &&
        templateDraft &&
        depositStatus.status === 'completed' && (
          <SaveTemplateForm
            draft={templateDraft}
            onSave={templatesApi.save}
            onDismiss={() => setTemplateDraft(null)}
          />
        )}

      {flags.refundGuarantees &&
        outcomeContext &&
        trackingTransactionId &&
        depositStatus.status === 'refunded' && (
          <RefundAckCard
            intentHash={outcomeContext.intentHash}
            anchorId={outcomeContext.anchorId}
            account={outcomeContext.publicKey}
            refunds={depositStatus.refunds}
            assetLabel={corridor.to}
          />
        )}

      <DepositDrawer
        rate={selectedRate}
        amount={amount}
        publicKey={publicKey ?? ''}
        onClose={() => setSelectedRate(null)}
        onDepositStarted={handleDepositStarted}
      />
    </div>
  );
}

export default function OnrampPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-4xl space-y-6 px-4 py-8" />}>
      <OnrampContent />
    </Suspense>
  );
}
