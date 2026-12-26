import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ExecuteDrawer } from '@/components/offramp/ExecuteDrawer';
import { acceptTerms } from '@/lib/consent';
import type { AnchorRate } from '@/types';

// The in-app cash-out (SEP-6) as the drawer shows it. The conversation with the anchor
// itself is covered in tests/sep6-in-app-cash-out.spec.ts.
configure({ asyncUtilTimeout: 12_000 });

const mocks = vi.hoisted(() => ({
  flags: { sep6CashOut: true },
  authenticate: vi.fn(),
  resolve: vi.fn(),
  runSep6: vi.fn(),
  initiateWithdraw: vi.fn(),
  buildPayment: vi.fn(),
  sign: vi.fn(),
}));

vi.mock('@/lib/flags', () => ({
  FLAGS: { INTENT_FLOW: false },
  flags: mocks.flags,
  isFlag: () => false,
}));
vi.mock('@/constants/app-anchors', async (original) => ({
  ...(await original<typeof import('@/constants/app-anchors')>()),
  APP_ANCHORS: [
    {
      id: 'both',
      name: 'Both Ways',
      homeDomain: 'both.example',
      corridors: ['usdc-usd'],
      assetCode: 'USDC',
      assetIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      seps: ['sep6', 'sep24'],
    },
  ],
}));
vi.mock('@/lib/stellar/sep10', async (original) => ({
  ...(await original<typeof import('@/lib/stellar/sep10')>()),
  authenticate: mocks.authenticate,
}));
vi.mock('@/lib/stellar/anchors', async (original) => ({
  ...(await original<typeof import('@/lib/stellar/anchors')>()),
  getResolvedAnchorById: mocks.resolve,
}));
vi.mock('@/lib/stellar/sep24', async (original) => ({
  ...(await original<typeof import('@/lib/stellar/sep24')>()),
  initiateWithdraw: mocks.initiateWithdraw,
}));
vi.mock('@/lib/stellar/sep6-withdraw', async (original) => ({
  ...(await original<typeof import('@/lib/stellar/sep6-withdraw')>()),
  runSep6Withdraw: mocks.runSep6,
}));
vi.mock('@/lib/stellar/horizon', () => ({
  buildWithdrawPayment: mocks.buildPayment,
  signAndSubmitPayment: mocks.sign,
}));
vi.mock('@/lib/payment-check', async (original) => ({
  ...(await original<typeof import('@/lib/payment-check')>()),
  checkBeforePayment: vi.fn(async () => ({ decision: 'allow', reasons: [], alternatives: [] })),
}));
vi.mock('@/components/offramp/AnchorWindow', () => ({
  AnchorWindow: () => <div>anchor page</div>,
}));

const KEY = 'GABCDEFGHIJKLMNOPQRSTUVWXYZ012345678901234567890123456789';
const RATE: AnchorRate = {
  anchorId: 'both',
  anchorName: 'Both Ways',
  corridorId: 'usdc-usd',
  fee: 1,
  feeType: 'flat',
  exchangeRate: 1,
  totalReceived: 4,
  source: 'sep6-info',
  updatedAt: new Date(),
};
const ANCHOR = {
  id: 'both',
  name: 'Both Ways',
  homeDomain: 'both.example',
  TRANSFER_SERVER: 'https://both.example/sep6',
  TRANSFER_SERVER_SEP0024: 'https://both.example/sep24',
  KYC_SERVER: 'https://both.example/sep12',
  ANCHOR_QUOTE_SERVER: null,
  capabilities: { sep10: true, sep24: true, sep6: true, sep12: true, sep38: false },
};
const PAYMENT = {
  transactionId: 'tx-1',
  withdrawAnchorAccount: 'GANCHOR',
  memo: '42',
  memoType: 'id',
  amountOut: '4',
};

function open() {
  const onExecuteStarted = vi.fn();
  render(
    <ExecuteDrawer
      rate={RATE}
      amount="5"
      publicKey={KEY}
      onClose={vi.fn()}
      onExecuteStarted={onExecuteStarted}
    />
  );
  return { user: userEvent.setup(), onExecuteStarted };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.flags.sep6CashOut = true;
  acceptTerms(KEY);
  mocks.resolve.mockResolvedValue(ANCHOR);
  mocks.authenticate.mockResolvedValue({ jwt: 'jwt' });
  mocks.buildPayment.mockResolvedValue({});
  mocks.sign.mockResolvedValue({ hash: 'hash' });
  mocks.initiateWithdraw.mockResolvedValue({ url: 'https://both.example/page', id: 'tx-24' });
});

describe('in-app cash-out', () => {
  it('asks in the app, pays where the anchor says, and tracks it', async () => {
    mocks.runSep6.mockImplementation(async (_params, io) => {
      const answers = await io.ask({ kind: 'details', fields: { first_name: {} } });
      expect(answers).toEqual({ first_name: 'Ada' });
      return PAYMENT;
    });
    const { user, onExecuteStarted } = open();

    await user.click(screen.getByRole('button', { name: 'Start Off-ramp' }));
    await user.type(await screen.findByLabelText(/First name/), 'Ada');
    expect(screen.getByText(/Stellar Intel does not receive or keep them/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send details' }));

    await waitFor(() => expect(onExecuteStarted).toHaveBeenCalled());
    expect(mocks.runSep6.mock.calls[0]![0]).toMatchObject({
      transferServer: 'https://both.example/sep6',
      kycServer: 'https://both.example/sep12',
      amount: '5',
    });
    expect(mocks.buildPayment).toHaveBeenCalledWith(
      expect.objectContaining({ anchorAccount: 'GANCHOR', memo: '42', memoType: 'id' })
    );
    expect(onExecuteStarted).toHaveBeenCalledWith(
      'tx-1',
      'https://both.example/sep6',
      'jwt',
      'both.example'
    );
    expect(mocks.initiateWithdraw).not.toHaveBeenCalled();
  });

  it('cancelling the form sends nothing and returns to the start', async () => {
    mocks.runSep6.mockImplementation((_params, io) =>
      io.ask({ kind: 'details', fields: { first_name: {} } })
    );
    const { user } = open();

    await user.click(screen.getByRole('button', { name: 'Start Off-ramp' }));
    await screen.findByLabelText(/First name/);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByRole('button', { name: 'Start Off-ramp' })).toBeInTheDocument();
    expect(mocks.buildPayment).not.toHaveBeenCalled();
  });

  it('says what it is waiting for, and can be cancelled then too', async () => {
    let signal: AbortSignal | undefined;
    mocks.runSep6.mockImplementation((_params, io) => {
      signal = io.signal;
      io.onWait('Both Ways is reviewing your details…');
      return new Promise(() => {});
    });
    const { user } = open();

    await user.click(screen.getByRole('button', { name: 'Start Off-ramp' }));
    expect(await screen.findByText('Both Ways is reviewing your details…')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(signal?.aborted).toBe(true);
    expect(await screen.findByRole('button', { name: 'Start Off-ramp' })).toBeInTheDocument();
  });

  it('can use the anchor’s own page instead', async () => {
    const { user } = open();
    await user.click(screen.getByRole('button', { name: /own page instead/ }));

    expect(await screen.findByText('anchor page')).toBeInTheDocument();
    expect(mocks.runSep6).not.toHaveBeenCalled();
  });

  it('goes to the anchor’s page, as before, while the flag is off', async () => {
    mocks.flags.sep6CashOut = false;
    const { user } = open();
    expect(screen.queryByRole('button', { name: /own page instead/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start Off-ramp' }));

    expect(await screen.findByText('anchor page')).toBeInTheDocument();
    expect(mocks.runSep6).not.toHaveBeenCalled();
  });

  it('says so before the wallet signs anything when the anchor has only SEP-6 and the flag is off', async () => {
    mocks.flags.sep6CashOut = false;
    mocks.resolve.mockResolvedValue({
      ...ANCHOR,
      TRANSFER_SERVER_SEP0024: null,
      capabilities: { ...ANCHOR.capabilities, sep24: false },
    });
    const { user } = open();
    await user.click(screen.getByRole('button', { name: 'Start Off-ramp' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/not switched on for it yet/);
    expect(mocks.authenticate).not.toHaveBeenCalled();
  });
});
