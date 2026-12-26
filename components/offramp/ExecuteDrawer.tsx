'use client';
import { useEffect, useRef, useState, type TouchEvent as ReactTouchEvent } from 'react';
import { authenticate, NetworkMismatchError } from '@/lib/stellar/sep10';
import {
  initiateWithdraw,
  getWithdrawTransactionRecord,
  type WithdrawTransactionRecord,
} from '@/lib/stellar/sep24';
import { getCorridorAsset, getResolvedAnchorById, sep38AssetId } from '@/lib/stellar/anchors';
import { buildWithdrawPayment, signAndSubmitPayment } from '@/lib/stellar/horizon';
import {
  assertSep38Capable,
  postSep38Quote,
  onQuoteExpired,
  QuoteExpiredError,
} from '@/lib/stellar/sep38';
import { measureClient } from '@/lib/metrics';
import { amountBucket, FUNNEL_EVENTS, trackFunnelEvent } from '@/lib/analytics';
import { checkMinReceive } from '@/lib/rate-ranking';
import { stepTimeEstimate } from '@/lib/stellar/step-estimates';
import { classifyExecuteError, isRetryableExecuteError } from '@/lib/errors/messages';
import type { AnchorRate, ExecuteDrawerStep, Sep38Quote } from '@/types';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { QuotePill } from '@/components/ui/QuotePill';
import { AnchorWindow } from './AnchorWindow';
import { Sep6KycForm } from './Sep6KycForm';
import { ConsentModal } from './ConsentModal';
import { acceptTerms, hasAcceptedTerms } from '@/lib/consent';
import { FLAGS, flags } from '@/lib/flags';
import { APP_ANCHORS } from '@/constants/app-anchors';
import { runSep6Withdraw, Sep6CashOutError, type Sep6Question } from '@/lib/stellar/sep6-withdraw';
import { buildKycForm } from '@/lib/stellar/sep6-form';
import type { KycAnswers } from '@/lib/stellar/sep12';
import { blockedMessage, checkBeforePayment, type PaymentCheckReason } from '@/lib/payment-check';
import { PaymentCheckNotice } from './PaymentCheckNotice';

// ─── Step definitions ─────────────────────────────────────────────────────────

const STEP_LABELS: Record<ExecuteDrawerStep, string> = {
  idle: 'Ready',
  checking: 'Checking the anchor’s health and price…',
  authenticating: 'Proving wallet ownership to anchor…',
  quoting: 'Locking in a firm quote…',
  initiating: 'Initiating withdrawal…',
  kyc: 'Finish on the anchor’s page…',
  form: 'Give the anchor your details…',
  building: 'Building payment transaction…',
  signing: 'Sign transaction in Freighter…',
  done: 'Transaction submitted',
  error: 'Something went wrong',
};

// ─── Props ────────────────────────────────────────────────────────────────────

// Distance in px a downward swipe must travel before the bottom sheet dismisses.
const DISMISS_THRESHOLD = 120;

interface ExecuteDrawerProps {
  rate: AnchorRate | null;
  amount: string;
  publicKey: string;
  /** Floor for the anchor's own amount_out estimate; the payment is blocked below it. */
  minReceive?: string | undefined;
  onClose: () => void;
  /** Called once the Stellar payment is submitted; closes the drawer and hands tracking data to the page. */
  onExecuteStarted: (
    transactionId: string,
    transferServer: string,
    jwt: string,
    anchorHomeDomain: string
  ) => void;
}

// ─── Component ────────────────────────────────────────────────────────────────

export function ExecuteDrawer({
  rate,
  amount,
  publicKey,
  minReceive,
  onClose,
  onExecuteStarted,
}: ExecuteDrawerProps) {
  const resetKey = rate ? `${rate.anchorId}:${amount}:${publicKey}` : 'closed';

  return (
    <ErrorBoundary
      resetKeys={[resetKey]}
      fallback={({ resetErrorBoundary }) => (
        <ExecuteDrawerErrorFallback
          anchorName={rate?.anchorName}
          isOpen={rate !== null}
          onChooseDifferentAnchor={() => {
            resetErrorBoundary();
            onClose();
          }}
          onRetry={resetErrorBoundary}
        />
      )}
    >
      <ExecuteDrawerContent
        rate={rate}
        amount={amount}
        publicKey={publicKey}
        minReceive={minReceive}
        onClose={onClose}
        onExecuteStarted={onExecuteStarted}
      />
    </ErrorBoundary>
  );
}

function ExecuteDrawerContent({
  rate,
  amount,
  publicKey,
  minReceive,
  onClose,
  onExecuteStarted,
}: ExecuteDrawerProps) {
  const [step, setStep] = useState<ExecuteDrawerStep>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorIsRetryable, setErrorIsRetryable] = useState(true);
  const [isNonRetryable, setIsNonRetryable] = useState(false);
  const [estimateNote, setEstimateNote] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [anchorSession, setAnchorSession] = useState<{
    url: string;
    transferServer: string;
    transactionId: string;
    jwt: string;
  } | null>(null);
  // The in-app cash-out (SEP-6): the form on screen, or what we are waiting for.
  const [question, setQuestion] = useState<Sep6Question | null>(null);
  const [waitingFor, setWaitingFor] = useState('');
  const answerRef = useRef<((answers: KycAnswers) => void) | null>(null);
  // True once the user has chosen the anchor's own page over the in-app form.
  const [preferAnchorPage, setPreferAnchorPage] = useState(false);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [showConsent, setShowConsent] = useState(false);
  // What we could not verify about this anchor. The user has to accept it before
  // the flow starts; a confirmed fault never gets this far.
  const [warnings, setWarnings] = useState<PaymentCheckReason[]>([]);
  // Warning codes the user accepted for the open anchor and corridor.
  const acceptedWarningsRef = useRef<ReadonlySet<string>>(new Set());
  const asset = rate ? getCorridorAsset(rate.corridorId) : null;

  // The firm SEP-38 quote locked in for this execution, when the anchor
  // supports one — drives the expiry countdown shown in the summary panel.
  const [firmQuote, setFirmQuote] = useState<Sep38Quote | null>(null);
  // Set by the onQuoteExpired watcher; checked at the next safe checkpoint
  // (before initiating and before building the payment) so a lapsed quote
  // surfaces a re-quote prompt instead of silently completing at a stale
  // price.
  const quoteExpiredRef = useRef(false);
  const quoteExpiryCleanupRef = useRef<(() => void) | null>(null);

  // Live downward-drag offset (px) of the mobile bottom sheet while a swipe is in
  // progress. 0 means the sheet is at rest. Driven by the touch handlers below.
  const [dragOffset, setDragOffset] = useState(0);
  const touchStartY = useRef<number | null>(null);

  // Holds the resolve/reject for the KYC Promise so AnchorWindow callbacks can
  // settle it without touching window globals.
  const kycResolveRef = useRef<((transactionId: string) => void) | null>(null);
  const kycRejectRef = useRef<((error: Error) => void) | null>(null);

  // Abort controller for in-flight network requests — cancelled on unmount.
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      quoteExpiryCleanupRef.current?.();
    };
  }, []);

  const isOpen = rate !== null;
  const openedForRef = useRef<string | null>(null);

  // Accepting a warning applies to one anchor on one corridor, for one opening.
  const checkKey = rate ? `${rate.anchorId}:${rate.corridorId}` : null;
  useEffect(() => {
    setWarnings([]);
    acceptedWarningsRef.current = new Set();
    setPreferAnchorPage(false);
  }, [checkKey]);

  const registeredSeps = APP_ANCHORS.find((a) => a.id === rate?.anchorId)?.seps ?? [];
  const offersInApp = flags.sep6CashOut && registeredSeps.includes('sep6');
  const canUseAnchorPage = offersInApp && registeredSeps.includes('sep24');

  // Fire when the drawer opens for a specific anchor + amount (once per open).
  useEffect(() => {
    if (!rate) {
      openedForRef.current = null;
      return;
    }
    const openKey = `${rate.anchorId}:${rate.corridorId}:${amount}`;
    if (openedForRef.current === openKey) return;
    openedForRef.current = openKey;
    trackFunnelEvent(FUNNEL_EVENTS.executeDrawerOpened, {
      corridor: rate.corridorId,
      anchor: rate.anchorId,
      amount_bucket: amountBucket(amount),
    });
  }, [rate, amount]);

  // Focus trap — keeps Tab/Shift+Tab cycling within the open dialog (or the
  // confirmation dialog on top of it, when shown) and restores focus to
  // whatever triggered the drawer once it's fully closed.
  const drawerRef = useRef<HTMLDivElement>(null);
  const confirmDialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    previouslyFocusedRef.current = document.activeElement as HTMLElement | null;
    return () => {
      previouslyFocusedRef.current?.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const container = showConfirmDialog ? confirmDialogRef.current : drawerRef.current;

    const getFocusable = () =>
      container
        ? Array.from(
            container.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          )
        : [];

    getFocusable()[0]?.focus();

    const handleTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const focusable = getFocusable();
      if (focusable.length === 0) return;

      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleTab);
    return () => window.removeEventListener('keydown', handleTab);
  }, [isOpen, showConfirmDialog, step]);

  // Handle escape key — close immediately when it's safe to do so (idle/
  // error), otherwise do nothing.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !isOpen) return;
      if (['idle', 'error'].includes(step)) {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, step, onClose]);

  // Lock background scroll while the drawer is open. Pinning <body> with
  // position:fixed (rather than overflow:hidden alone) is what makes the lock
  // stick on iOS Safari, where touch scrolling otherwise leaks through.
  useEffect(() => {
    if (!isOpen) return;

    const { body } = document;
    const scrollY = window.scrollY;
    const prev = {
      position: body.style.position,
      top: body.style.top,
      width: body.style.width,
      overflow: body.style.overflow,
    };

    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.width = '100%';
    body.style.overflow = 'hidden';

    return () => {
      body.style.position = prev.position;
      body.style.top = prev.top;
      body.style.width = prev.width;
      body.style.overflow = prev.overflow;
      window.scrollTo(0, scrollY);
    };
  }, [isOpen]);

  /** Shows a form and waits for the user to send it. Cancelling rejects. */
  const askUser = (next: Sep6Question): Promise<KycAnswers> => {
    setQuestion(next);
    return new Promise<KycAnswers>((resolve, reject) => {
      answerRef.current = resolve;
      kycRejectRef.current = reject;
    }).finally(() => {
      answerRef.current = null;
      kycRejectRef.current = null;
      setQuestion(null);
    });
  };

  async function handleExecute(options: { onAnchorPage?: boolean } = {}) {
    if (!rate) return;
    const onAnchorPage = options.onAnchorPage ?? preferAnchorPage;

    // First execution for this wallet requires acknowledging the Terms (#741).
    // Placed here rather than on the button so any other caller of
    // handleExecute — the error-state Retry, for one — is gated too.
    if (!hasAcceptedTerms(publicKey)) {
      setShowConsent(true);
      return;
    }

    abortRef.current?.abort();
    abortRef.current = new AbortController();
    const { signal } = abortRef.current;

    const funnelProps = {
      corridor: rate.corridorId,
      anchor: rate.anchorId,
      amount_bucket: amountBucket(amount),
    };
    setStep('checking');
    setErrorMsg(null);
    setIsNonRetryable(false);
    setEstimateNote(null);
    setTxHash(null);
    setFirmQuote(null);
    quoteExpiredRef.current = false;
    quoteExpiryCleanupRef.current?.();
    quoteExpiryCleanupRef.current = null;

    // Ends the flow, before anything is sent, when what the anchor says it will
    // pay is under the user's floor.
    const stopBelowMinReceive = (anchorSays: string, amount: string, floor: string) => {
      const currency = rate.corridorId.split('-')[1]?.toUpperCase() ?? '';
      setErrorMsg(
        `${anchorSays} ${amount} ${currency}, below your minimum of ${floor} ${currency}. Nothing has been sent. Choose another anchor or try again later.`
      );
      setIsNonRetryable(true);
      setErrorIsRetryable(false);
      setStep('error');
      trackFunnelEvent(FUNNEL_EVENTS.executionFailed, { error_class: 'below_min_receive' });
    };

    // Runs the health and price check. False means the flow has ended, or is
    // waiting for the user to accept a warning.
    const passesCheck = async (): Promise<boolean> => {
      const check = await checkBeforePayment({
        anchorId: rate.anchorId,
        corridorId: rate.corridorId,
        direction: 'offramp',
        signal,
      });
      if (check.decision === 'block') {
        setErrorMsg(blockedMessage(check));
        setIsNonRetryable(true);
        setErrorIsRetryable(false);
        setStep('error');
        trackFunnelEvent(FUNNEL_EVENTS.executionFailed, {
          ...funnelProps,
          error_class: 'anchor_check_blocked',
        });
        return false;
      }
      if (check.reasons.some((r) => !acceptedWarningsRef.current.has(r.code))) {
        setWarnings(check.reasons);
        setStep('idle');
        return false;
      }
      return true;
    };

    try {
      // Before anything else: is this anchor safe to pay right now?
      if (!(await passesCheck())) return;
      setWarnings([]);
      trackFunnelEvent(FUNNEL_EVENTS.executionConfirmed, funnelProps);
      setStep('authenticating');

      // Step 0 — Resolve anchor capabilities
      const anchor = await getResolvedAnchorById(rate.anchorId);
      const anchorName = anchor.name ?? rate.anchorName ?? 'Anchor';

      // In the app (SEP-6) when the anchor offers it, or on the anchor's page (SEP-24).
      const hasPage = anchor.capabilities.sep24;
      const inApp =
        flags.sep6CashOut && Boolean(anchor.TRANSFER_SERVER) && !(onAnchorPage && hasPage);
      // Before the wallet is asked to sign anything.
      if (!inApp && !hasPage) {
        throw new Sep6CashOutError(
          `${anchorName} has no page to cash out on, and cash-outs inside the app are not switched on for it yet. Nothing has been sent. Choose another anchor.`
        );
      }

      // Step 1 — SEP-10 auth
      const auth = await authenticate(anchor, publicKey);

      // Step 1.5 — Lock in a firm SEP-38 quote, when the anchor advertises
      // one, so the withdrawal executes at a binding price instead of the
      // indicative rate shown in the table. Anchors without SEP-38 support
      // fall through to the indicative flow unchanged.
      const payoutAsset = `iso4217:${rate.corridorId.split('-')[1]?.toUpperCase()}`;
      let quoteId: string | undefined;
      let quoteServer: string | null = null;
      try {
        quoteServer = assertSep38Capable(anchor);
      } catch {
        quoteServer = null;
      }

      if (quoteServer) {
        setStep('quoting');
        const quote = await postSep38Quote(quoteServer, auth.jwt, {
          sell_asset: sep38AssetId(asset!),
          buy_asset: payoutAsset,
          sell_amount: amount,
          context: inApp ? 'sep6' : 'sep24',
        });
        // Binding only means the anchor will honour its own number, which need
        // not be the one in the table. Hold it to the same floor.
        const quoted = checkMinReceive(quote.buy_amount, minReceive);
        if (!quoted.ok) {
          stopBelowMinReceive(`${anchorName}'s firm quote is`, quoted.amountOut, quoted.minReceive);
          return;
        }
        setFirmQuote(quote);
        quoteId = quote.id;
        quoteExpiryCleanupRef.current = onQuoteExpired(quote, () => {
          quoteExpiredRef.current = true;
        });
      }

      let transferServer: string;
      let transactionId: string;
      let record: WithdrawTransactionRecord;

      if (inApp) {
        // Steps 2 to 4 — the anchor's questions, answered in the app
        setStep('form');
        transferServer = anchor.TRANSFER_SERVER!;
        const payment = await runSep6Withdraw(
          {
            anchorName,
            transferServer,
            // SEP-12 is served from TRANSFER_SERVER when the anchor names no other.
            kycServer: anchor.KYC_SERVER ?? transferServer,
            jwt: auth.jwt,
            account: publicKey,
            assetCode: asset!.code,
            amount,
            ...(quoteId ? { quote: { id: quoteId, destinationAsset: payoutAsset } } : {}),
          },
          { ask: askUser, onWait: setWaitingFor, signal }
        );
        transactionId = payment.transactionId;
        record = payment;
        if (quoteExpiredRef.current) throw new QuoteExpiredError();
        setStep('building');
      } else {
        // Step 2 — Initiate SEP-24 withdraw
        setStep('initiating');
        if (quoteExpiredRef.current) throw new QuoteExpiredError();
        const withdrawResp = await initiateWithdraw(
          anchor,
          {
            assetCode: asset!.code,
            assetIssuer: asset!.issuer ?? '',
            amount,
            account: publicKey,
            jwt: auth.jwt,
            ...(quoteId ? { quoteId } : {}),
          },
          signal
        );

        // Step 3 — the anchor's own page, where the user gives their details
        transferServer = anchor.TRANSFER_SERVER_SEP0024!;
        setAnchorSession({
          url: withdrawResp.url,
          transferServer,
          transactionId: withdrawResp.id,
          jwt: auth.jwt,
        });
        setStep('kyc');

        // Settled by AnchorWindow once the anchor is ready to be paid.
        transactionId = await new Promise<string>((resolve, reject) => {
          kycResolveRef.current = resolve;
          kycRejectRef.current = reject;
        });

        // Clear refs once the Promise has settled.
        kycResolveRef.current = null;
        kycRejectRef.current = null;

        // KYC can take anywhere from seconds to minutes — re-check the firm
        // quote here rather than silently building a payment against a price
        // the anchor may no longer honor.
        if (quoteExpiredRef.current) throw new QuoteExpiredError();

        // Step 4 — Fetch transaction record
        setStep('building');
        record = await getWithdrawTransactionRecord(
          transferServer,
          transactionId,
          auth.jwt,
          signal
        );
      }

      // Min-receive guard (#1503): compare the anchor's own amount_out estimate
      // with the floor before the user signs, firm quote or not. With a firm
      // quote already checked above, a missing estimate needs no note.
      const check = checkMinReceive(record.amountOut, minReceive);
      if (!check.ok) {
        stopBelowMinReceive(
          `${anchorName} now estimates you'll receive`,
          check.amountOut,
          check.minReceive
        );
        return;
      }
      if (check.reason === 'no_estimate' && quoteId === undefined) {
        setEstimateNote(
          "This anchor didn't share an estimate before payment. The final amount is set by the anchor."
        );
      }

      // The anchor's window can stay open for a long time, so check again before
      // the user signs. A new warning returns them to the start to accept it.
      if (!(await passesCheck())) return;

      // Step 5 — Build payment
      const tx = await buildWithdrawPayment({
        sourcePublicKey: publicKey,
        anchorAccount: record.withdrawAnchorAccount,
        amount,
        memo: record.memo,
        memoType: record.memoType,
        assetCode: asset!.code,
        assetIssuer: asset!.issuer ?? '',
      });

      // Step 6 — Sign and submit
      setStep('signing');
      const result = await measureClient('tx_submit_latency', () => signAndSubmitPayment(tx), {
        anchorId: anchor.homeDomain,
      });
      setTxHash(result.hash ?? null);
      setStep('done');
      trackFunnelEvent(FUNNEL_EVENTS.executionCompleted, funnelProps);
      quoteExpiryCleanupRef.current?.();
      quoteExpiryCleanupRef.current = null;

      // Hand tracking data to the page, then close so StatusTracker owns the viewport.
      onExecuteStarted(transactionId, transferServer, auth.jwt, anchor.homeDomain);
      onClose();
    } catch (err) {
      // Freighter is on the wrong network — surface the dedicated
      // "switch network" guidance without retrying the sign.
      if (err instanceof NetworkMismatchError) {
        setErrorMsg(err.message);
        setErrorIsRetryable(false);
        setStep('error');
        trackFunnelEvent(FUNNEL_EVENTS.executionFailed, {
          ...funnelProps,
          error_class: 'network_mismatch',
        });
        return;
      }

      const message = err instanceof Error ? err.message : 'Unknown error';

      // Ignore aborted requests (component unmounted mid-flow).
      if ((err as Error).name === 'AbortError') return;

      // Determine if it's a "User Rejected" case to avoid noisy error UI.
      if (message.includes('User rejected') || message.includes('User cancelled')) {
        setStep('idle');
        return;
      }

      setErrorMsg(classifyExecuteError(err));
      setErrorIsRetryable(isRetryableExecuteError(err));
      setStep('error');
      trackFunnelEvent(FUNNEL_EVENTS.executionFailed, {
        ...funnelProps,
        error_class: 'execute_error',
      });
    } finally {
      // Ensure refs are cleaned up even on unexpected throws.
      kycResolveRef.current = null;
      kycRejectRef.current = null;
    }
  }

  const isRunning = !['idle', 'done', 'error'].includes(step);

  // ─── Bottom-sheet swipe-to-dismiss (mobile only) ────────────────────────────
  // CSS-first: these handlers only feed a translateY offset; app/globals.css
  // owns the snap-back animation and disables the transition mid-drag. The grab
  // handle is hidden at ≥1024px (lg:hidden), so this never fires on the desktop
  // centered-modal layout.
  const handleSwipeStart = (event: ReactTouchEvent) => {
    const touch = event.touches[0];
    if (!touch) return;
    touchStartY.current = touch.clientY;
  };

  const handleSwipeMove = (event: ReactTouchEvent) => {
    if (touchStartY.current === null) return;
    const touch = event.touches[0];
    if (!touch) return;
    const delta = touch.clientY - touchStartY.current;
    setDragOffset(delta > 0 ? delta : 0); // only track downward drags
  };

  const handleSwipeEnd = () => {
    if (touchStartY.current === null) return;
    const dismissed = dragOffset > DISMISS_THRESHOLD;
    touchStartY.current = null;
    setDragOffset(0); // release: CSS transitions the sheet back to rest

    if (!dismissed) return;
    // Mirror the Escape/backdrop behaviour: confirm before tearing down an
    // in-flight flow, otherwise just close.
    if (isRunning) {
      setShowConfirmDialog(true);
    } else {
      onClose();
    }
  };

  const handleKycComplete = (transactionId: string) => {
    kycResolveRef.current?.(transactionId);
  };

  const handleKycCancel = () => {
    kycRejectRef.current?.(new Error('User cancelled the transaction'));
  };

  const handleKycError = (error: Error) => {
    kycRejectRef.current?.(error);
  };

  const handleAcceptWarnings = () => {
    acceptedWarningsRef.current = new Set(warnings.map((w) => w.code));
    void handleExecute();
  };

  const handleConsentAccept = () => {
    acceptTerms(publicKey);
    setShowConsent(false);
    // Re-enter execution now that consent is recorded.
    void handleExecute();
  };

  // Ends the in-app flow wherever it is: with a form open, or waiting for the anchor.
  const handleSep6Cancel = () => {
    kycRejectRef.current?.(new Error('User cancelled the transaction'));
    abortRef.current?.abort();
    setStep('idle');
  };

  const handleConfirmClose = () => {
    setShowConfirmDialog(false);
    if (step === 'form') handleSep6Cancel();
    kycRejectRef.current?.(new Error('User cancelled the transaction'));
    onClose();
  };

  const handleCancelClose = () => {
    setShowConfirmDialog(false);
  };

  const handleStartOver = () => {
    setErrorMsg(null);
    setIsNonRetryable(false);
    setEstimateNote(null);
    setStep('idle');
  };

  return (
    <>
      {/* Backdrop — always mounted so opening/closing gets a real opacity
          transition rather than an abrupt mount/unmount. */}
      <div
        className={`fixed inset-0 z-40 bg-black/40 backdrop-blur-sm transition-opacity duration-200 motion-reduce:transition-none ${
          isOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={isRunning ? undefined : onClose}
        aria-hidden="true"
      />

      {/* Drawer */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="Execute off-ramp"
        // Closed means off-screen, not unmounted: keep it away from screen
        // readers and the Tab order until it opens.
        aria-hidden={!isOpen}
        inert={!isOpen}
        data-dragging={dragOffset > 0 ? 'true' : undefined}
        style={dragOffset > 0 ? { transform: `translateY(${dragOffset}px)` } : undefined}
        className={`bottom-sheet fixed bottom-0 left-0 right-0 z-50 rounded-t-2xl bg-bg-subtle transition-transform duration-300 lg:bottom-auto lg:left-1/2 lg:right-auto lg:top-1/2 lg:w-full lg:max-w-[480px] lg:-translate-x-1/2 lg:rounded-2xl ${
          isOpen ? 'translate-y-0 lg:-translate-y-1/2' : 'translate-y-full lg:translate-y-[50dvh]'
        }`}
      >
        {/* Grab handle — swipe down to dismiss. Mobile bottom sheet only. */}
        <div
          className="bottom-sheet-handle flex justify-center pt-3 lg:hidden"
          onTouchStart={handleSwipeStart}
          onTouchMove={handleSwipeMove}
          onTouchEnd={handleSwipeEnd}
        >
          <span
            aria-hidden="true"
            className="h-1.5 w-10 rounded-full bg-border dark:bg-bg-sunken"
          />
        </div>

        <div className="max-h-[calc(90dvh-2rem)] overflow-y-auto px-6 pb-6 pt-4 sm:p-6">
          {/* Header */}
          <div className="mb-5 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-primary-text">
              Off-ramp via {rate?.anchorName ?? ''}
            </h2>
            <button
              onClick={onClose}
              disabled={isRunning}
              aria-label="Close"
              className="rounded-lg p-1 text-secondary-text hover:text-secondary-text disabled:opacity-40 dark:hover:text-secondary-text"
            >
              <svg
                aria-hidden="true"
                className="h-5 w-5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>

          {/* Summary */}
          {rate && (
            <div className="mb-5 rounded-xl border border-border p-4">
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-fg-muted">You send</dt>
                  <dd className="font-medium text-primary-text">
                    {amount} {asset?.code}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-fg-muted">Fee</dt>
                  <dd className="text-secondary-text">
                    {rate.fee} {asset?.code}
                  </dd>
                </div>
                <div className="flex justify-between border-t border-border pt-2">
                  <dt className="font-medium text-secondary-text">You receive</dt>
                  <dd className="font-semibold text-status-up">
                    {(rate.totalReceived ?? 0).toLocaleString()}{' '}
                    {rate.corridorId.split('-')[1]?.toUpperCase()}
                  </dd>
                </div>
                {firmQuote && (
                  <div className="flex items-center justify-between border-t border-border pt-2">
                    <dt className="text-fg-muted">Price</dt>
                    <dd>
                      <QuotePill
                        source="sep38"
                        expiresAt={new Date(firmQuote.expires_at)}
                        onExpire={() => {
                          quoteExpiredRef.current = true;
                        }}
                      />
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          )}

          {/* The anchor's page — offered only during the kyc step */}
          {step === 'kyc' && anchorSession && (
            <div className="mb-5">
              <AnchorWindow
                {...anchorSession}
                anchorName={rate?.anchorName ?? 'the anchor'}
                direction="withdraw"
                onComplete={handleKycComplete}
                onCancel={handleKycCancel}
                onError={handleKycError}
              />
            </div>
          )}

          {/* The anchor's questions, asked in the app (SEP-6 and SEP-12) */}
          {step === 'form' && question && (
            <Sep6KycForm
              // A new question is a new form; a refused one keeps what was typed.
              key={`${Object.keys(question.fields).join()}:${question.error ?? ''}`}
              schema={buildKycForm(question.fields)}
              title={
                question.kind === 'method'
                  ? 'Choose how to be paid'
                  : `${rate?.anchorName} needs these details`
              }
              {...(question.kind === 'details' && {
                intro: `They go straight to ${rate?.anchorName}. Stellar Intel does not receive or keep them.`,
              })}
              submitLabel={question.kind === 'method' ? 'Continue' : 'Send details'}
              {...(question.answers ? { initialValues: question.answers } : {})}
              {...(question.error ? { initialError: question.error } : {})}
              onSubmit={async (answers) => answerRef.current?.(answers)}
              onCancel={handleSep6Cancel}
            />
          )}
          {step === 'form' && !question && (
            <div className="py-6 text-center">
              <p role="status" className="text-sm text-secondary-text text-pretty">
                {waitingFor}
              </p>
              <button
                type="button"
                onClick={handleSep6Cancel}
                className="mt-4 text-sm text-secondary-text underline hover:text-primary-text"
              >
                Cancel
              </button>
            </div>
          )}

          {/* Estimate note (e.g. no estimate shared) */}
          {estimateNote && (
            <p className="mb-4 rounded-lg bg-bg-sunken px-3 py-2 text-xs text-secondary-text">
              {estimateNote}
            </p>
          )}

          {step === 'idle' && <PaymentCheckNotice reasons={warnings} />}

          {/* Step indicator — hidden during KYC iframe and SEP-6 form */}
          {step !== 'kyc' && step !== 'form' && (
            <StepIndicator
              step={step}
              inApp={offersInApp && !(canUseAnchorPage && preferAnchorPage)}
            />
          )}

          {/* Error message */}
          {step === 'error' && errorMsg && (
            <p
              role="alert"
              className="mt-3 rounded-lg bg-bg-sunken px-3 py-2 text-sm text-status-down"
            >
              {errorMsg}
            </p>
          )}

          {/* Success — tx hash */}
          {step === 'done' && txHash && (
            <p className="mt-3 rounded-lg bg-accent-subtle px-3 py-2 text-xs font-mono text-status-up">
              {txHash}
            </p>
          )}

          {/* CTA — hidden during KYC iframe */}
          {step !== 'kyc' && step !== 'form' && (
            <div className="mt-5">
              {step === 'idle' && (
                <div className="flex flex-col items-center">
                  <button
                    onClick={warnings.length > 0 ? handleAcceptWarnings : () => handleExecute()}
                    className="w-full rounded-xl bg-accent py-3 text-sm font-semibold text-background transition-colors hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-2"
                  >
                    {warnings.length > 0
                      ? 'I understand, continue'
                      : FLAGS.INTENT_FLOW
                        ? 'Sign intent'
                        : 'Start Off-ramp'}
                  </button>
                  {FLAGS.INTENT_FLOW && (
                    <p className="mt-2 text-center text-xs text-fg-muted">
                      One signature, any outcome.
                    </p>
                  )}
                  {canUseAnchorPage && warnings.length === 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPreferAnchorPage(true);
                        void handleExecute({ onAnchorPage: true });
                      }}
                      className="mt-3 text-sm text-secondary-text underline hover:text-primary-text"
                    >
                      Use {rate?.anchorName}&apos;s own page instead
                    </button>
                  )}
                </div>
              )}
              {isRunning && (
                <button
                  disabled
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-3 text-sm font-semibold text-background opacity-75"
                >
                  <Spinner />
                  {STEP_LABELS[step]}
                </button>
              )}
              {step === 'error' &&
                (isNonRetryable ? (
                  <button
                    onClick={onClose}
                    className="w-full rounded-xl bg-bg-sunken py-3 text-sm font-semibold text-primary-text transition-colors hover:bg-bg-sunken dark:hover:bg-bg-sunken"
                  >
                    Close
                  </button>
                ) : (
                  <button
                    onClick={errorIsRetryable ? () => handleExecute() : handleStartOver}
                    className="w-full rounded-xl bg-accent py-3 text-sm font-semibold text-background transition-colors hover:opacity-90"
                  >
                    {errorIsRetryable ? 'Retry' : 'Start Over'}
                  </button>
                ))}
              {step === 'done' && (
                <button
                  onClick={onClose}
                  className="w-full rounded-xl bg-bg-sunken py-3 text-sm font-semibold text-primary-text transition-colors hover:bg-bg-sunken dark:hover:bg-bg-sunken"
                >
                  Close
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Confirmation Dialog */}
      <ConsentModal
        open={showConsent}
        onAccept={handleConsentAccept}
        onCancel={() => setShowConsent(false)}
      />
      {showConfirmDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="fixed inset-0 bg-black/50" onClick={handleCancelClose} />
          <div
            ref={confirmDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Cancel off-ramp?"
            className="relative z-10 mx-4 max-w-sm rounded-lg bg-bg-subtle p-6"
          >
            <h3 className="mb-2 text-lg font-semibold text-primary-text">Cancel Off-ramp?</h3>
            <p className="mb-6 text-sm text-secondary-text">
              Are you sure you want to cancel the off-ramp process? This will close the KYC form and
              you&apos;ll need to start over.
            </p>
            <div className="flex gap-3">
              <button
                onClick={handleCancelClose}
                className="flex-1 rounded-lg border border-control-border px-4 py-2 text-sm font-medium text-secondary-text transition-colors hover:bg-bg-sunken dark:hover:bg-bg-sunken"
              >
                Keep Going
              </button>
              <button
                onClick={handleConfirmClose}
                className="flex-1 rounded-lg bg-status-down px-4 py-2 text-sm font-medium text-background transition-colors hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-status-down focus:ring-offset-2"
              >
                Cancel Process
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function ExecuteDrawerErrorFallback({
  anchorName,
  isOpen,
  onChooseDifferentAnchor,
  onRetry,
}: {
  anchorName: string | undefined;
  isOpen: boolean;
  onChooseDifferentAnchor: () => void;
  onRetry: () => void;
}) {
  return (
    <>
      <div
        className={`fixed inset-0 z-40 bg-black/40 backdrop-blur-sm transition-opacity duration-200 motion-reduce:transition-none ${
          isOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        aria-hidden="true"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Off-ramp error"
        // Closed means off-screen, not unmounted: keep it away from screen
        // readers and the Tab order until it opens.
        aria-hidden={!isOpen}
        inert={!isOpen}
        className={`fixed bottom-0 left-0 right-0 z-50 rounded-t-2xl bg-bg-subtle transition-transform duration-300 lg:bottom-auto lg:left-1/2 lg:right-auto lg:top-1/2 lg:w-full lg:max-w-[480px] lg:-translate-x-1/2 lg:rounded-2xl ${
          isOpen ? 'translate-y-0 lg:-translate-y-1/2' : 'translate-y-full lg:translate-y-[50dvh]'
        }`}
      >
        <div className="p-6">
          <h2 className="text-lg font-semibold text-primary-text">Off-ramp unavailable</h2>
          <p className="mt-2 text-sm text-secondary-text">
            We could not render the {anchorName ? `${anchorName} ` : ''}off-ramp flow.
          </p>

          <div className="mt-5 space-y-3">
            <button
              onClick={onRetry}
              className="w-full rounded-xl bg-accent py-3 text-sm font-semibold text-background transition-colors hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-2"
            >
              Retry
            </button>
            <button
              onClick={onChooseDifferentAnchor}
              className="w-full rounded-xl bg-bg-sunken py-3 text-sm font-semibold text-primary-text transition-colors hover:bg-bg-sunken dark:hover:bg-bg-sunken"
            >
              Choose different anchor
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

const ORDERED_STEPS: ExecuteDrawerStep[] = [
  'checking',
  'authenticating',
  'quoting',
  'initiating',
  'kyc',
  'form',
  'building',
  'signing',
  'done',
];

function StepIndicator({ step, inApp }: { step: ExecuteDrawerStep; inApp: boolean }) {
  if (step === 'idle') return null;
  // Details are given in the app or on the anchor's page, never both.
  const hidden: ExecuteDrawerStep[] = inApp ? ['initiating', 'kyc'] : ['form'];
  const steps = ORDERED_STEPS.filter((s) => !hidden.includes(s));

  return (
    <ol className="space-y-1">
      {steps.map((s) => {
        const currentIdx = steps.indexOf(step === 'error' ? 'checking' : step);
        const thisIdx = steps.indexOf(s);
        const isComplete = step !== 'error' && thisIdx < steps.indexOf(step);
        const isActive = s === step && step !== 'error' && step !== 'done';
        const isPending = thisIdx > currentIdx && step !== 'done';

        return (
          <li key={s} className="flex items-center gap-2 text-xs">
            {/* Pending steps stay low-contrast on purpose — inactive controls are
                exempt from WCAG 1.4.3, and the active step has to stand out (#755). */}
            <span
              className={`flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full text-[10px] font-bold
 ${isComplete ? 'bg-status-up text-white' : ''}
                ${isActive ? 'bg-accent text-background animate-pulse' : ''}
                ${isPending ? 'bg-bg-sunken text-fg-muted ' : ''}
                ${step === 'done' ? 'bg-status-up text-white' : ''}
              `}
            >
              {isComplete || step === 'done' ? '✓' : thisIdx + 1}
            </span>
            <span
              className={
                isActive
                  ? 'font-medium text-accent'
                  : isComplete || step === 'done'
                    ? 'text-fg-muted line-through dark:text-fg-muted'
                    : 'text-secondary-text'
              }
            >
              {STEP_LABELS[s]}
              {stepTimeEstimate(s) && (
                <span className="text-secondary-text"> ({stepTimeEstimate(s)})</span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Spinner() {
  return (
    <svg
      aria-hidden="true"
      className="h-4 w-4 animate-spin"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      role="status"
      aria-label="Loading"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
      />
    </svg>
  );
}
