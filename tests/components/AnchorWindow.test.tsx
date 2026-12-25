import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/stellar/sep24', () => ({ getSep24Transaction: vi.fn() }));

import { AnchorWindow, type AnchorWindowProps } from '@/components/offramp/AnchorWindow';
import { getSep24Transaction } from '@/lib/stellar/sep24';
import type { Sep24Transaction, WithdrawStatusValue } from '@/types';

const mockTx = vi.mocked(getSep24Transaction);

const tx = (status: WithdrawStatusValue, message?: string): Sep24Transaction => ({
  id: 'txn-1',
  status,
  updatedAt: new Date(),
  ...(message ? { message } : {}),
});

function setup(over: Partial<AnchorWindowProps> = {}) {
  const props: AnchorWindowProps = {
    url: 'https://anchor.example/withdraw?token=abc',
    anchorName: 'Example',
    direction: 'withdraw',
    transferServer: 'https://anchor.example/sep24',
    transactionId: 'txn-1',
    jwt: 'jwt',
    onComplete: vi.fn(),
    onCancel: vi.fn(),
    onError: vi.fn(),
    ...over,
  };
  const { unmount } = render(<AnchorWindow {...props} />);
  return { ...props, unmount };
}

const polls = (n: number) => act(() => vi.advanceTimersByTimeAsync(3_000 * n));

describe('AnchorWindow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockTx.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('links to the anchor in its own tab, never in a frame', () => {
    mockTx.mockResolvedValue(tx('incomplete'));
    setup();
    const link = screen.getByRole('link', { name: "Open Example's page" });
    expect(link).toHaveAttribute('href', 'https://anchor.example/withdraw?token=abc');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('opens a small window and closes it when done', async () => {
    const popup = { close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    mockTx.mockResolvedValue(tx('incomplete'));
    const { unmount } = setup();

    // fireEvent returns false when the default action, opening a tab, was prevented.
    expect(fireEvent.click(screen.getByRole('link'))).toBe(false);
    expect(open.mock.calls[0]?.[0]).toBe('https://anchor.example/withdraw?token=abc');
    expect(open.mock.calls[0]?.[2]).toContain('popup');
    expect(popup.close).not.toHaveBeenCalled();

    unmount();
    expect(popup.close).toHaveBeenCalledOnce();
  });

  it('falls back to a tab when the browser blocks the window', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    mockTx.mockResolvedValue(tx('incomplete'));
    setup();
    const prevented = vi.fn();
    const link = screen.getByRole('link');
    link.parentElement!.addEventListener('click', (event) => {
      prevented(event.defaultPrevented);
      event.preventDefault();
    });
    fireEvent.click(link);
    // React listens at the root, above this parent, so check once it has run too.
    expect(window.open).toHaveBeenCalledOnce();
    expect(prevented).toHaveBeenCalledWith(false);
  });

  it('completes a withdrawal only when the anchor is ready to be paid', async () => {
    mockTx
      .mockResolvedValueOnce(tx('incomplete'))
      .mockResolvedValueOnce(tx('pending_anchor'))
      .mockResolvedValue(tx('pending_user_transfer_start'));
    const { onComplete } = setup();
    vi.spyOn(window, 'open').mockReturnValue({
      close: vi.fn(),
    } as unknown as Window);
    fireEvent.click(screen.getByRole('link'));

    await polls(1);
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for you to finish');
    await polls(1);
    expect(screen.getByRole('status')).toHaveTextContent('reviewing your details');
    expect(onComplete).not.toHaveBeenCalled();
    await polls(1);
    expect(onComplete).toHaveBeenCalledExactlyOnceWith('txn-1');

    await polls(3);
    expect(mockTx).toHaveBeenCalledTimes(3);
  });

  it('completes a deposit once it is no longer incomplete', async () => {
    mockTx.mockResolvedValueOnce(tx('incomplete')).mockResolvedValue(tx('pending_anchor'));
    const { onComplete } = setup({ direction: 'deposit' });
    await polls(1);
    expect(onComplete).not.toHaveBeenCalled();
    await polls(1);
    expect(onComplete).toHaveBeenCalledWith('txn-1');
  });

  it('stops with the reason when the anchor ends the transaction', async () => {
    mockTx.mockResolvedValue(tx('error', 'identity check failed'));
    const { onComplete, onError } = setup();
    await polls(1);
    expect(vi.mocked(onError).mock.calls[0]?.[0].message).toContain('identity check failed');
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('rides out a dropped request but not a dead server', async () => {
    mockTx.mockRejectedValue(new Error('network down'));
    const { onError } = setup();
    await polls(4);
    expect(onError).not.toHaveBeenCalled();
    await polls(1);
    expect(onError).toHaveBeenCalledOnce();
  });

  it.each(['javascript:alert(1)', 'http://anchor.example/withdraw', 'not a url'])(
    'refuses to open %s',
    (url) => {
      const { onError } = setup({ url });
      expect(onError).toHaveBeenCalledOnce();
      expect(screen.queryByRole('link')).toBeNull();
    }
  );

  it('lets the user cancel', () => {
    mockTx.mockResolvedValue(tx('incomplete'));
    const { onCancel } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
