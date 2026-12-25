import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { configure, render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ExecuteDrawer } from '@/components/offramp/ExecuteDrawer';
import type { AnchorRate } from '@/types';
import { acceptTerms, clearAcceptance } from '@/lib/consent';

// This spec drives the whole off-ramp flow, and its sep10 mock calls
// `importActual`, which loads the real Stellar SDK on first use. On a cold or
// loaded runner that transform alone can exceed testing-library's default 1000 ms
// `waitFor` limit, which made tests here fail intermittently (about 1 run in 8
// locally) with "expected vi.fn() to be called" or "Unable to find an element".
// 5 s was not enough on a busy CI runner either (a run failed at 5053 ms on node
// 22 while node 20 passed), so this is 12 s: still under the 15 s test timeout, so
// a real failure is reported by `waitFor`, not by the test timing out.
configure({ asyncUtilTimeout: 12_000 });

// ─── Module mocks ─────────────────────────────────────────────────────────────

vi.mock('@/lib/stellar/sep10', async () => {
  const actual = await vi.importActual<any>('@/lib/stellar/sep10');
  return {
    ...actual,
    authenticate: vi.fn(),
  };
});

vi.mock('@/lib/stellar/sep24', async () => {
  const actual = await vi.importActual<any>('@/lib/stellar/sep24');
  return {
    ...actual,
    initiateWithdraw: vi.fn(),
    getWithdrawTransactionRecord: vi.fn(),
  };
});

vi.mock('@/lib/stellar/sep1', () => ({
  getTransferServer: vi.fn(),
}));

vi.mock('@/lib/stellar/sep38', async () => {
  const actual = await vi.importActual<any>('@/lib/stellar/sep38');
  return {
    ...actual,
    postSep38Quote: vi.fn(),
  };
});

vi.mock('@/lib/stellar/anchors', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/stellar/anchors')>('@/lib/stellar/anchors');
  return { ...actual, getAnchorById: vi.fn(), getResolvedAnchorById: vi.fn() };
});

vi.mock('@/lib/stellar/horizon', () => ({
  buildWithdrawPayment: vi.fn(),
  signAndSubmitPayment: vi.fn(),
}));

vi.mock('@/lib/payment-check', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/payment-check')>()),
  checkBeforePayment: vi.fn(),
}));

vi.mock('@/components/offramp/AnchorWindow', async () => {
  const React = await import('react');
  return {
    AnchorWindow: ({
      url,
      onComplete,
      onCancel,
    }: {
      onComplete: (transactionId: string) => void;
      onCancel: () => void;
      onError: (error: Error) => void;
      url: string;
    }) => {
      // Layout effect, not effect: the listener must exist as soon as the mock is
      // in the DOM. Tests dispatch the anchor's message right after `waitFor`
      // finds it, and a passive effect can still be pending then, which loses the
      // message and times the test out.
      React.useLayoutEffect(() => {
        const handler = (event: MessageEvent) => {
          if (event.origin !== new URL(url).origin) return;
          const data = event.data as { type?: string; transaction_id?: string };
          if (data.type === 'stellar_transaction_created' && data.transaction_id) {
            onComplete(data.transaction_id);
          } else if (data.type === 'stellar_cancel') {
            onCancel();
          }
        };
        window.addEventListener('message', handler);
        return () => window.removeEventListener('message', handler);
      }, [url, onCancel, onComplete]);

      return React.createElement('div', { 'data-testid': 'anchor-window-mock' });
    },
  };
});

import * as sep10 from '@/lib/stellar/sep10';
import * as sep24 from '@/lib/stellar/sep24';
import * as sep38 from '@/lib/stellar/sep38';
import * as sep1 from '@/lib/stellar/sep1';
import * as anchors from '@/lib/stellar/anchors';
import * as horizon from '@/lib/stellar/horizon';
import * as analytics from '@/lib/analytics';
import { checkBeforePayment, PaymentCheckUnavailableError } from '@/lib/payment-check';

const mockCheck = vi.mocked(checkBeforePayment);
const mockAuthenticate = vi.mocked(sep10.authenticate);
const mockInitiateWithdraw = vi.mocked(sep24.initiateWithdraw);
const mockGetWithdrawTransactionRecord = vi.mocked(sep24.getWithdrawTransactionRecord);
const mockPostSep38Quote = vi.mocked(sep38.postSep38Quote);
const _mockGetTransferServer = vi.mocked(sep1.getTransferServer);
const mockGetAnchorById = vi.mocked(anchors.getAnchorById);
const mockGetResolvedAnchorById = vi.mocked(anchors.getResolvedAnchorById);
const mockBuildWithdrawPayment = vi.mocked(horizon.buildWithdrawPayment);
const mockSignAndSubmitPayment = vi.mocked(horizon.signAndSubmitPayment);
const mockTrackFunnelEvent = vi.spyOn(analytics, 'trackFunnelEvent');

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const RATE: AnchorRate = {
  anchorId: 'cowrie',
  anchorName: 'Cowrie',
  corridorId: 'usdc-ngn',
  fee: 2,
  feeType: 'flat',
  exchangeRate: 1580,
  totalReceived: 154840,
  source: 'sep24-fee' as const,
  updatedAt: new Date(),
};

const ANCHOR = {
  id: 'cowrie',
  name: 'Cowrie',
  homeDomain: 'cowrie.exchange',
  corridors: ['usdc-ngn'],
  assetCode: 'USDC',
  assetIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
};

const RESOLVED_ANCHOR = {
  ...ANCHOR,
  TRANSFER_SERVER_SEP0024: 'https://transfer.cowrie.exchange',
  WEB_AUTH_ENDPOINT: 'https://auth.cowrie.exchange',
  SIGNING_KEY: 'G...',
  domain: 'cowrie.exchange',
  ANCHOR_QUOTE_SERVER: null,
  NETWORK_PASSPHRASE: null,
  ORG_URL: null,
  ORG_SUPPORT_EMAIL: null,
  ORG_SUPPORT_URL: null,
  CURRENCIES: [
    { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' },
  ],
  capabilities: { sep10: true, sep24: true, sep38: false, sep12: false },
};

const SEP38_ANCHOR = {
  ...RESOLVED_ANCHOR,
  ANCHOR_QUOTE_SERVER: 'https://quotes.cowrie.exchange',
  capabilities: { sep10: true, sep24: true, sep38: true, sep12: false },
};

const FIRM_QUOTE = {
  id: 'quote-firm-abc',
  price: '1580',
  total_price: '1578',
  sell_amount: '100',
  buy_amount: '157800',
  fee: { total: '2' },
  expires_at: new Date(Date.now() + 60_000).toISOString(),
  context: 'sep24' as const,
};

const PUBLIC_KEY = 'GABCDEFGHIJKLMNOPQRSTUVWXYZ012345678901234567890123456789';

const AUTH = {
  jwt: 'test.jwt.token',
  anchorDomain: 'cowrie.exchange',
  publicKey: PUBLIC_KEY,
  expiresAt: new Date(Date.now() + 86400_000),
};

const PASSES = { decision: 'allow' as const, reasons: [], alternatives: [] };

beforeEach(() => {
  vi.clearAllMocks();
  // These tests exercise execution, not consent. Pre-accept the Terms for the
  // test wallet so the one-time acknowledgment gate (#741) does not stand in
  // front of every assertion — the gate itself is covered in tests/consent.spec.tsx.
  acceptTerms(PUBLIC_KEY);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '',
    })) as unknown as typeof fetch
  );
  mockCheck.mockReset();
  mockCheck.mockResolvedValue(PASSES);
  mockGetAnchorById.mockReturnValue(ANCHOR);
  mockGetResolvedAnchorById.mockResolvedValue(RESOLVED_ANCHOR);
  mockAuthenticate.mockResolvedValue(AUTH);
  mockInitiateWithdraw.mockResolvedValue({
    type: 'interactive_customer_info_needed',
    url: 'https://anchor.example/kyc',
    id: 'txn-abc-123',
  });
  mockGetWithdrawTransactionRecord.mockResolvedValue({
    withdrawAnchorAccount: 'GANCHOR123',
    memo: 'TEST_MEMO',
    memoType: 'text',
  });
  mockBuildWithdrawPayment.mockResolvedValue({} as never);
  mockSignAndSubmitPayment.mockResolvedValue({ hash: 'abc123txhash' } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('ExecuteDrawer', () => {
  it('renders the dialog shell but no anchor name when rate is null', () => {
    render(
      <ExecuteDrawer
        rate={null}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );
    expect(screen.queryByRole('dialog', { hidden: true })).toBeInTheDocument();
    // No anchor-specific content should appear
    expect(screen.queryByText('Cowrie')).not.toBeInTheDocument();
    expect(screen.queryByText('100 USDC')).not.toBeInTheDocument();
  });

  it('shows the anchor name and transaction summary when a rate is provided', () => {
    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );
    expect(screen.getByText(/Cowrie/)).toBeInTheDocument();
    expect(screen.getByText('100 USDC')).toBeInTheDocument();
    expect(screen.getByText('Start Off-ramp')).toBeInTheDocument();
  });

  it('runs through the full happy path and shows the tx hash', async () => {
    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() => expect(mockInitiateWithdraw).toHaveBeenCalled());

    expect(mockAuthenticate).toHaveBeenCalledWith(RESOLVED_ANCHOR, PUBLIC_KEY);

    await waitFor(() => expect(screen.getByTestId('anchor-window-mock')).toBeInTheDocument());

    // In happy path, simulate completion
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'stellar_transaction_created', transaction_id: 'txn-123' },
          origin: 'https://anchor.example',
        })
      );
    });

    await waitFor(() => expect(screen.getByText('abc123txhash')).toBeInTheDocument());

    expect(mockBuildWithdrawPayment).toHaveBeenCalled();
    expect(mockSignAndSubmitPayment).toHaveBeenCalled();
  });

  it('executes with the selected non-USDC corridor asset', async () => {
    const brlRate = { ...RATE, corridorId: 'brl-brl' };
    mockGetResolvedAnchorById.mockResolvedValue(SEP38_ANCHOR);
    mockPostSep38Quote.mockResolvedValue(FIRM_QUOTE);

    render(
      <ExecuteDrawer
        rate={brlRate}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    expect(screen.getByText('100 BRL')).toBeInTheDocument();
    expect(screen.getByText('2 BRL')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() => expect(screen.getByTestId('anchor-window-mock')).toBeInTheDocument());
    expect(mockPostSep38Quote).toHaveBeenCalledWith(
      'https://quotes.cowrie.exchange',
      AUTH.jwt,
      expect.objectContaining({
        sell_asset: 'stellar:BRL:GDVKY2GU2DRXWTBEYJJWSFXIGBZV6AZNBVVSUHEPZI54LIS6BA7DVVSP',
      })
    );

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'stellar_transaction_created', transaction_id: 'txn-brl' },
          origin: 'https://anchor.example',
        })
      );
    });

    await waitFor(() => expect(mockSignAndSubmitPayment).toHaveBeenCalled());
    expect(mockInitiateWithdraw).toHaveBeenCalledWith(
      SEP38_ANCHOR,
      expect.objectContaining({
        assetCode: 'BRL',
        assetIssuer: 'GDVKY2GU2DRXWTBEYJJWSFXIGBZV6AZNBVVSUHEPZI54LIS6BA7DVVSP',
      }),
      expect.anything()
    );
    expect(mockBuildWithdrawPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        assetCode: 'BRL',
        assetIssuer: 'GDVKY2GU2DRXWTBEYJJWSFXIGBZV6AZNBVVSUHEPZI54LIS6BA7DVVSP',
      })
    );
  });

  it('shows the error message and a Retry button for an unclassified (retryable) failure', async () => {
    mockAuthenticate.mockRejectedValue(new Error('SEP-10 challenge failed'));

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() => expect(screen.getByText('SEP-10 challenge failed')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('shows dedicated switch-network guidance when Freighter is on the wrong network', async () => {
    const NetworkMismatchError = vi.mocked(sep10).NetworkMismatchError;
    mockAuthenticate.mockRejectedValue(new NetworkMismatchError('Mainnet (Public)', 'Testnet'));

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() =>
      expect(
        screen.getByText(/Switch network in Freighter to Mainnet \(Public\)/)
      ).toBeInTheDocument()
    );
    expect(screen.getByText(/currently set to Testnet/)).toBeInTheDocument();
    // A network mismatch needs the user to switch Freighter's network first —
    // retrying the same sign would just fail again, so it's non-retryable.
    expect(screen.getByRole('button', { name: 'Start Over' })).toBeInTheDocument();
  });

  it('shows the error when the user cancels the KYC popup', async () => {
    mockInitiateWithdraw.mockResolvedValueOnce({
      type: 'interactive_customer_info_needed',
      url: 'https://anchor.example/kyc',
      id: 'tx-123',
    });

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    // Wait for auth to complete
    await waitFor(() => expect(mockAuthenticate).toHaveBeenCalled());

    // Wait for the popup to open
    await waitFor(() => expect(mockInitiateWithdraw).toHaveBeenCalled());

    // The component sets isKycPending = true.
    // Close the popup simulating a cancellation:
    act(() => {
      // In tests, window.removeEventListener is not easily triggered by the mock popup
      // unless we manually dispatch the message event it expects.
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'stellar_cancel' },
          origin: 'https://anchor.example',
        })
      );
    });

    await waitFor(
      () => {
        expect(screen.getByText('Start Off-ramp')).toBeInTheDocument();
        expect(screen.queryByText(/User cancelled the transaction/)).not.toBeInTheDocument();
      },
      { timeout: 2000 }
    );
  });

  it('calls onClose when the X button is clicked in idle state', () => {
    const onClose = vi.fn();
    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={onClose}
        onExecuteStarted={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes the drawer on Escape in idle state', () => {
    const onClose = vi.fn();
    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={onClose}
        onExecuteStarted={vi.fn()}
      />
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes the drawer on Escape in error state', async () => {
    const onClose = vi.fn();
    mockAuthenticate.mockRejectedValue(new Error('Auth failed'));
    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={onClose}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));
    await screen.findByText('Auth failed');

    // The Escape handler closes over `step`, so it is torn down and
    // re-registered on every transition. `findByText` resolves at commit, but
    // that re-registration is a passive effect that runs after paint — so a
    // synchronous keyDown on the next line can reach the listener still built
    // for `step === 'authenticating'`, whose guard rejects it. That is the
    // node-22 flake in #947. Draining effects first removes the race.
    //
    // Not wrapped in `waitFor`: that retries its callback, so a slow first
    // attempt would fire Escape twice and break toHaveBeenCalledOnce().
    await act(async () => {});

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not close the drawer on Escape in done or mid-flow states', async () => {
    const onClose = vi.fn();
    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={onClose}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));
    await waitFor(() => expect(mockInitiateWithdraw).toHaveBeenCalled());

    // In authenticating/initiating step
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // Wait for the KYC step to mount before settling it. Dispatching the message
    // as soon as initiateWithdraw has merely been *called* loses the event on a
    // slow runner, because the drawer has not reached 'kyc' yet and never gets
    // to 'done'. The happy-path test waits the same way.
    await waitFor(() => expect(screen.getByTestId('anchor-window-mock')).toBeInTheDocument());

    // Settle KYC to reach done step
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'stellar_transaction_created', transaction_id: 'txn-123' },
          origin: 'https://anchor.example',
        })
      );
    });

    await waitFor(() => expect(screen.getByText('abc123txhash')).toBeInTheDocument());

    expect(onClose).toHaveBeenCalledOnce();
    onClose.mockClear();

    // In done step
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  // ─── Firm SEP-38 quote wiring ─────────────────────────────────────────────

  it('requests a firm SEP-38 quote and threads quote_id into the withdraw request for a SEP-38 anchor', async () => {
    mockGetResolvedAnchorById.mockResolvedValue(SEP38_ANCHOR);
    mockPostSep38Quote.mockResolvedValue(FIRM_QUOTE);

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() =>
      expect(mockPostSep38Quote).toHaveBeenCalledWith(
        'https://quotes.cowrie.exchange',
        AUTH.jwt,
        expect.objectContaining({
          sell_asset: `stellar:${SEP38_ANCHOR.assetCode}:${SEP38_ANCHOR.assetIssuer}`,
          buy_asset: 'iso4217:NGN',
          sell_amount: '100',
          context: 'sep24',
        })
      )
    );

    await waitFor(() =>
      expect(mockInitiateWithdraw).toHaveBeenCalledWith(
        SEP38_ANCHOR,
        expect.objectContaining({ quoteId: FIRM_QUOTE.id }),
        expect.anything()
      )
    );

    // Firm quote countdown is visible in the summary panel.
    expect(screen.getByRole('timer')).toHaveAccessibleName(/Firm quote expires in/);
  });

  it('skips the firm quote step and omits quoteId for anchors without SEP-38 support', async () => {
    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() => expect(mockInitiateWithdraw).toHaveBeenCalled());

    expect(mockPostSep38Quote).not.toHaveBeenCalled();
    const [, params] = mockInitiateWithdraw.mock.calls[0]!;
    expect(params).not.toHaveProperty('quoteId');
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
  });

  it('shows a re-quote prompt instead of silently completing when the firm quote expires mid-flow', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mockGetResolvedAnchorById.mockResolvedValue(SEP38_ANCHOR);
      mockPostSep38Quote.mockResolvedValue({
        ...FIRM_QUOTE,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      });

      render(
        <ExecuteDrawer
          rate={RATE}
          amount="100"
          publicKey={PUBLIC_KEY}
          onClose={vi.fn()}
          onExecuteStarted={vi.fn()}
        />
      );

      fireEvent.click(screen.getByText('Start Off-ramp'));

      await waitFor(() => expect(screen.getByTestId('anchor-window-mock')).toBeInTheDocument());

      // Let the quote's expiry timer fire before the (human-driven) KYC step completes.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(61_000);
      });

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'stellar_transaction_created', transaction_id: 'txn-123' },
            origin: 'https://anchor.example',
          })
        );
      });

      await waitFor(() =>
        expect(
          screen.getByText(/Your firm quote expired before the transaction/)
        ).toBeInTheDocument()
      );
      expect(mockBuildWithdrawPayment).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops with error copy and does not sign when estimate is below the minReceive floor', async () => {
    mockGetWithdrawTransactionRecord.mockResolvedValue({
      withdrawAnchorAccount: 'GANCHOR123',
      memo: 'TEST_MEMO',
      memoType: 'text',
      amountOut: '150000',
    });

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        minReceive="151743.20"
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() => expect(screen.getByTestId('anchor-window-mock')).toBeInTheDocument());

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'stellar_transaction_created', transaction_id: 'txn-123' },
          origin: 'https://anchor.example',
        })
      );
    });

    await waitFor(() =>
      expect(
        screen.getByText(
          "Cowrie now estimates you'll receive 150000 NGN, below your minimum of 151743.20 NGN. Nothing has been sent. Choose another anchor or try again later."
        )
      ).toBeInTheDocument()
    );

    expect(mockSignAndSubmitPayment).not.toHaveBeenCalled();
    expect(mockTrackFunnelEvent).toHaveBeenCalledWith('execution_failed', {
      error_class: 'below_min_receive',
    });
    expect(screen.queryByRole('button', { name: 'Try Again' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThan(0);
  });

  it('proceeds to sign and submit payment when estimate meets the minReceive floor', async () => {
    mockGetWithdrawTransactionRecord.mockResolvedValue({
      withdrawAnchorAccount: 'GANCHOR123',
      memo: 'TEST_MEMO',
      memoType: 'text',
      amountOut: '155000',
    });

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        minReceive="151743.20"
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() => expect(screen.getByTestId('anchor-window-mock')).toBeInTheDocument());

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'stellar_transaction_created', transaction_id: 'txn-123' },
          origin: 'https://anchor.example',
        })
      );
    });

    await waitFor(() => expect(screen.getByText('Transaction submitted')).toBeInTheDocument());

    expect(mockBuildWithdrawPayment).toHaveBeenCalled();
    expect(mockSignAndSubmitPayment).toHaveBeenCalled();
    expect(screen.queryByText(/below your minimum of/)).not.toBeInTheDocument();
  });

  it('proceeds to sign and displays the note when anchor does not provide an estimate', async () => {
    mockGetWithdrawTransactionRecord.mockResolvedValue({
      withdrawAnchorAccount: 'GANCHOR123',
      memo: 'TEST_MEMO',
      memoType: 'text',
    });

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        minReceive="151743.20"
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() => expect(screen.getByTestId('anchor-window-mock')).toBeInTheDocument());

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'stellar_transaction_created', transaction_id: 'txn-123' },
          origin: 'https://anchor.example',
        })
      );
    });

    await waitFor(() => expect(screen.getByText('Transaction submitted')).toBeInTheDocument());

    expect(
      screen.getByText(
        "This anchor didn't share an estimate before payment. The final amount is set by the anchor."
      )
    ).toBeInTheDocument();
    expect(mockSignAndSubmitPayment).toHaveBeenCalled();
  });

  // The real quote parser, fed the answer a live quote server gave for 100 USDC.
  it('stops before initiateWithdraw when the firm quote is rejected', async () => {
    const actual = await vi.importActual<typeof sep38>('@/lib/stellar/sep38');
    mockGetResolvedAnchorById.mockResolvedValue(SEP38_ANCHOR);
    mockPostSep38Quote.mockImplementation(actual.postSep38Quote);
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              id: 'quote-bad',
              expires_at: new Date(Date.now() + 60_000).toISOString(),
              total_price: '0.18',
              price: '0.17',
              sell_asset: `stellar:${ANCHOR.assetCode}:${ANCHOR.assetIssuer}`,
              sell_amount: '100',
              buy_asset: 'iso4217:NGN',
              buy_amount: '17',
              fee: { total: '1.00', asset: 'iso4217:NGN' },
            }),
            { status: 200 }
          )
      )
    );

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() =>
      expect(screen.getByText(/contradicts itself.*Nothing has been sent/)).toBeInTheDocument()
    );
    expect(mockInitiateWithdraw).not.toHaveBeenCalled();
    expect(mockSignAndSubmitPayment).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  // A firm quote binds the anchor to its own number, not to the one the user was
  // shown, so it is held to the same floor.
  it('stops before the anchor flow when the firm quote is below the minReceive floor', async () => {
    mockGetResolvedAnchorById.mockResolvedValue(SEP38_ANCHOR);
    mockPostSep38Quote.mockResolvedValue({ ...FIRM_QUOTE, buy_amount: '17' });

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        minReceive="151743.20"
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));

    await waitFor(() =>
      expect(
        screen.getByText(
          "Cowrie's firm quote is 17 NGN, below your minimum of 151743.20 NGN. Nothing has been sent. Choose another anchor or try again later."
        )
      ).toBeInTheDocument()
    );

    expect(mockInitiateWithdraw).not.toHaveBeenCalled();
    expect(mockSignAndSubmitPayment).not.toHaveBeenCalled();
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(mockTrackFunnelEvent).toHaveBeenCalledWith('execution_failed', {
      error_class: 'below_min_receive',
    });
  });

  it.each([
    ['below', '100', false],
    ['above', '157800', true],
  ])(
    'after a firm quote, an anchor estimate %s the floor decides whether to sign',
    async (_where, amountOut, signs) => {
      mockGetResolvedAnchorById.mockResolvedValue(SEP38_ANCHOR);
      mockPostSep38Quote.mockResolvedValue(FIRM_QUOTE);
      mockGetWithdrawTransactionRecord.mockResolvedValue({
        withdrawAnchorAccount: 'GANCHOR123',
        memo: 'TEST_MEMO',
        memoType: 'text',
        amountOut,
      });

      render(
        <ExecuteDrawer
          rate={RATE}
          amount="100"
          publicKey={PUBLIC_KEY}
          minReceive="151743.20"
          onClose={vi.fn()}
          onExecuteStarted={vi.fn()}
        />
      );

      fireEvent.click(screen.getByText('Start Off-ramp'));
      await waitFor(() => expect(screen.getByTestId('anchor-window-mock')).toBeInTheDocument());
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'stellar_transaction_created', transaction_id: 'txn-123' },
            origin: 'https://anchor.example',
          })
        );
      });

      if (signs) {
        await waitFor(() => expect(mockSignAndSubmitPayment).toHaveBeenCalled());
      } else {
        await waitFor(() =>
          expect(screen.getByText(/below your minimum of 151743.20 NGN/)).toBeInTheDocument()
        );
        expect(mockSignAndSubmitPayment).not.toHaveBeenCalled();
      }
    }
  );

  it('does not claim a missing estimate when a firm quote was locked', async () => {
    mockGetResolvedAnchorById.mockResolvedValue(SEP38_ANCHOR);
    mockPostSep38Quote.mockResolvedValue(FIRM_QUOTE);
    mockGetWithdrawTransactionRecord.mockResolvedValue({
      withdrawAnchorAccount: 'GANCHOR123',
      memo: 'TEST_MEMO',
      memoType: 'text',
    });

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        minReceive="151743.20"
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Start Off-ramp'));
    await waitFor(() => expect(screen.getByTestId('anchor-window-mock')).toBeInTheDocument());
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'stellar_transaction_created', transaction_id: 'txn-123' },
          origin: 'https://anchor.example',
        })
      );
    });

    await waitFor(() => expect(mockSignAndSubmitPayment).toHaveBeenCalled());
    expect(screen.queryByText(/didn't share an estimate/)).not.toBeInTheDocument();
  });
});

describe('ExecuteDrawer — Terms gate (#741)', () => {
  it('prompts for consent instead of executing on a wallet that has not accepted', async () => {
    clearAcceptance(PUBLIC_KEY);
    const { authenticate } = await import('@/lib/stellar/sep10');

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /start off-ramp|sign intent/i }));

    // The consent dialog appears and execution has not begun — no SEP-10 auth,
    // which is the first thing handleExecute does.
    expect(await screen.findByRole('dialog', { name: /before you continue/i })).toBeVisible();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('does not prompt a wallet that has already accepted', () => {
    acceptTerms(PUBLIC_KEY);

    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /start off-ramp|sign intent/i }));

    expect(screen.queryByRole('dialog', { name: /before you continue/i })).toBeNull();
  });
});

describe('ExecuteDrawer while closed', () => {
  it('is hidden from assistive technology and cannot take focus', () => {
    const { container } = render(
      <ExecuteDrawer
        rate={null}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    expect(container.querySelector('[role="dialog"]')).toHaveAttribute('inert');
  });
});

describe('ExecuteDrawer — health and price check', () => {
  const UNPRICED = {
    decision: 'confirm' as const,
    reasons: [
      { code: 'PRICE_UNKNOWN', severity: 'confirm' as const, message: 'Price not verified.' },
    ],
    alternatives: [],
  };
  const OFF_MARKET = {
    decision: 'block' as const,
    reasons: [
      { code: 'PRICE_OFF_MARKET', severity: 'block' as const, message: 'Price is 97.1% below.' },
    ],
    alternatives: ['Other Anchor'],
  };

  function open() {
    render(
      <ExecuteDrawer
        rate={RATE}
        amount="100"
        publicKey={PUBLIC_KEY}
        onClose={vi.fn()}
        onExecuteStarted={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText('Start Off-ramp'));
  }

  async function completeKyc() {
    await screen.findByTestId('anchor-window-mock');
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'stellar_transaction_created', transaction_id: 'txn-123' },
          origin: 'https://anchor.example',
        })
      );
    });
  }

  it('blocks a faulty anchor before contacting it, and names one that passes', async () => {
    mockCheck.mockResolvedValue(OFF_MARKET);
    open();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Price is 97.1% below. Nothing has been sent.');
    expect(alert).toHaveTextContent('Other Anchor passes our checks');
    expect(screen.queryByText('Retry')).not.toBeInTheDocument();
    expect(mockAuthenticate).not.toHaveBeenCalled();
  });

  it('asks before using an anchor whose price it cannot verify', async () => {
    mockCheck.mockResolvedValue(UNPRICED);
    open();

    const accept = await screen.findByText('I understand, continue');
    expect(screen.getByText('Price not verified.')).toBeInTheDocument();
    expect(mockAuthenticate).not.toHaveBeenCalled();

    fireEvent.click(accept);
    await completeKyc();
    await waitFor(() => expect(mockSignAndSubmitPayment).toHaveBeenCalled());
  });

  it('checks again before signing, and does not sign if the anchor has failed since', async () => {
    mockCheck.mockResolvedValueOnce(PASSES).mockResolvedValueOnce(OFF_MARKET);
    open();
    await completeKyc();

    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing has been sent.');
    expect(mockCheck).toHaveBeenCalledTimes(2);
    expect(mockBuildWithdrawPayment).not.toHaveBeenCalled();
    expect(mockSignAndSubmitPayment).not.toHaveBeenCalled();
  });

  it('does not continue when the check itself fails, and offers a retry', async () => {
    mockCheck.mockRejectedValue(new PaymentCheckUnavailableError());
    open();

    expect(await screen.findByRole('alert')).toHaveTextContent('could not check this anchor');
    expect(screen.getByText('Retry')).toBeInTheDocument();
    expect(mockAuthenticate).not.toHaveBeenCalled();
  });
});
