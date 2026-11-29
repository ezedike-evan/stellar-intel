import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StandingOrderForm } from '@/components/recurring/StandingOrderForm';
import * as WalletContextModule from '@/contexts/WalletContext';
import { signIntent } from '@/lib/intent/sign';
import { StandingAuthorizationTermsSchema } from '@/types/recurring';

vi.mock('@/contexts/WalletContext');
vi.mock('@/lib/intent/sign', () => ({ signIntent: vi.fn() }));
vi.mock('@/lib/intent/anchor-accounts', () => ({
  registeredAnchorsForCorridor: () => ['anchor-a', 'anchor-b'],
}));

const mockUseWallet = vi.mocked(WalletContextModule.useWallet);
const mockSignIntent = vi.mocked(signIntent);
const SENDER = `G${'A'.repeat(55)}`;

const wallet = {
  isInstalled: true,
  isConnected: true,
  publicKey: SENDER,
  network: 'PUBLIC',
  error: null,
  connect: vi.fn(),
  disconnect: vi.fn(),
};

function stopDate(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// AmountInput reports a typed amount after a 250 ms debounce.
async function fillForm({ anchors = ['anchor-b'] }: { anchors?: string[] } = {}) {
  fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '100' } });
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  fireEvent.change(screen.getByLabelText('Stop date'), { target: { value: stopDate(30) } });
  for (const anchor of anchors) fireEvent.click(screen.getByLabelText(anchor));
}

function submitButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: /sign and create standing order/i });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  mockUseWallet.mockReturnValue(wallet as ReturnType<typeof WalletContextModule.useWallet>);
  mockSignIntent.mockImplementation(
    async () =>
      ({
        intentHash: 'f'.repeat(64),
        signature: 'c2lnbmF0dXJl',
        publicKey: SENDER,
      }) as Awaited<ReturnType<typeof signIntent>>
  );
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  try {
    window.localStorage.clear();
  } catch {
    // storage unavailable in this environment; the helpers tolerate that
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('StandingOrderForm (REC010)', () => {
  it('builds terms with the chosen anchors and posts { terms, termsHash, signature, publicKey }', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id }), { status: 201 }));
    const onCreated = vi.fn();
    render(<StandingOrderForm onCreated={onCreated} />);

    await fillForm({ anchors: ['anchor-b'] });
    expect(submitButton()).not.toBeDisabled();
    fireEvent.click(submitButton());

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(id));
    expect(mockSignIntent).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/recurring');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(Object.keys(body).sort()).toEqual(['publicKey', 'signature', 'terms', 'termsHash']);
    expect(body.termsHash).toBe('f'.repeat(64));
    expect(body.signature).toBe('c2lnbmF0dXJl');
    expect(body.publicKey).toBe(SENDER);
    expect(body.terms.anchorAllowlist).toEqual(['anchor-b']);
    expect(body.terms.sender).toBe(SENDER);
    expect(body.terms.perPeriodCap).toBe(body.terms.amount);
    expect(StandingAuthorizationTermsSchema.safeParse(body.terms).success).toBe(true);
    // The terms that were posted are the terms that were signed.
    expect(mockSignIntent.mock.calls[0]?.[0]).toEqual(body.terms);
  });

  it("shows the API's 422 code in the alert", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ code: 'TERMS_INVALID', message: 'bad terms' }), {
        status: 422,
      })
    );
    const onCreated = vi.fn();
    render(<StandingOrderForm onCreated={onCreated} />);

    await fillForm();
    fireEvent.click(submitButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('TERMS_INVALID');
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('disables submit when no wallet is connected', async () => {
    mockUseWallet.mockReturnValue({
      ...wallet,
      isConnected: false,
      publicKey: null,
    } as ReturnType<typeof WalletContextModule.useWallet>);
    render(<StandingOrderForm onCreated={vi.fn()} />);

    await fillForm();
    expect(submitButton()).toBeDisabled();
    expect(screen.getByText(/connect your wallet/i)).toBeInTheDocument();
  });

  it('blocks submit until at least one anchor is selected', async () => {
    render(<StandingOrderForm onCreated={vi.fn()} />);

    await fillForm({ anchors: [] });
    expect(submitButton()).toBeDisabled();
    fireEvent.click(submitButton());
    expect(mockSignIntent).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText('anchor-a'));
    expect(submitButton()).not.toBeDisabled();
  });
});
