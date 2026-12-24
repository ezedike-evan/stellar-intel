'use client';
import { useEffect, useRef, useState } from 'react';
import { getSep24Transaction } from '@/lib/stellar/sep24';
import type { WithdrawStatusValue } from '@/types';

const POLL_MS = 3_000;
/** Failed status reads in a row before giving up; a single dropped request is normal. */
const MAX_FAILED_POLLS = 5;

const ENDED: ReadonlySet<WithdrawStatusValue> = new Set([
  'error',
  'expired',
  'no_market',
  'too_small',
  'too_large',
  'refunded',
]);

/**
 * Opens `url` in a small window over the app, or returns null if the browser blocks it.
 * The window keeps its opener: without one the browser will not let us close it when the
 * user has finished, and SEP-24 lets the anchor's page rely on it.
 */
function openPopup(url: string): Window | null {
  const width = 500;
  const height = 760;
  const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
  const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);
  return window.open(
    url,
    'anchor-window',
    `popup,width=${width},height=${height},left=${left},top=${top}`
  );
}

export interface AnchorWindowProps {
  url: string;
  anchorName: string;
  direction: 'withdraw' | 'deposit';
  transferServer: string;
  transactionId: string;
  jwt: string;
  onComplete: (transactionId: string) => void;
  onCancel: () => void;
  onError: (error: Error) => void;
}

/**
 * Opens the anchor's SEP-24 page in a small window (a tab where windows are blocked,
 * and on phones), waits for the anchor to say the user has finished, then closes it.
 *
 * It is never embedded: anchors ask for identity and bank details, so they refuse to
 * be framed (`X-Frame-Options`). Nor does it wait for a message from the page, which
 * SEP-24 does not require. The transaction status is the signal every anchor gives:
 * a withdrawal is ready to pay at `pending_user_transfer_start`, and a deposit is
 * under way once it is no longer `incomplete`.
 */
export function AnchorWindow({
  url,
  anchorName,
  direction,
  transferServer,
  transactionId,
  jwt,
  onComplete,
  onCancel,
  onError,
}: AnchorWindowProps) {
  const [opened, setOpened] = useState(false);
  const [status, setStatus] = useState<WithdrawStatusValue>('incomplete');

  const popup = useRef<Window | null>(null);
  useEffect(() => () => popup.current?.close(), []);

  // Parents pass new functions on each render; that must not restart the polling.
  const handlers = useRef({ onComplete, onError });
  useEffect(() => {
    handlers.current = { onComplete, onError };
  });

  // The address comes from the anchor, so it is only ever opened as https.
  const isHttps = URL.canParse(url) && new URL(url).protocol === 'https:';

  useEffect(() => {
    if (!isHttps) {
      handlers.current.onError(new Error('The anchor sent an address that is not secure.'));
      return;
    }
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;

    const poll = async () => {
      try {
        const tx = await getSep24Transaction(transferServer, transactionId, jwt, abort.signal);
        if (abort.signal.aborted) return;
        failures = 0;
        setStatus(tx.status);
        if (ENDED.has(tx.status)) {
          handlers.current.onError(
            new Error(
              `The anchor closed this transaction (${tx.message ?? tx.status.replaceAll('_', ' ')}).`
            )
          );
          return;
        }
        const ready =
          direction === 'withdraw'
            ? tx.status === 'pending_user_transfer_start'
            : tx.status !== 'incomplete';
        if (ready) {
          handlers.current.onComplete(transactionId);
          return;
        }
      } catch (err) {
        if (abort.signal.aborted) return;
        failures += 1;
        if (failures >= MAX_FAILED_POLLS) {
          handlers.current.onError(err instanceof Error ? err : new Error(String(err)));
          return;
        }
      }
      timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);

    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [isHttps, direction, transferServer, transactionId, jwt]);

  if (!isHttps) return null;

  return (
    <div className="border-border rounded-xl border p-6 text-center">
      <h3 className="text-primary-text text-base font-semibold text-balance">
        Continue on {anchorName}&apos;s page
      </h3>
      <p className="text-secondary-text mx-auto mt-2 max-w-prose text-sm text-pretty">
        {anchorName} asks for your details on its own page, in a separate window. When you have
        finished there, this continues by itself.
      </p>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          setOpened(true);
          popup.current?.close();
          popup.current = openPopup(url);
          // Blocked: let the link open a tab instead.
          if (popup.current) event.preventDefault();
        }}
        className="bg-accent text-background focus:ring-accent mt-4 inline-block rounded-lg px-4 py-2 text-sm font-medium transition-colors hover:opacity-90 focus:ring-2 focus:ring-offset-2 focus:outline-none"
      >
        {opened ? 'Open the page again' : `Open ${anchorName}'s page`}
      </a>
      <p role="status" className="text-secondary-text mt-4 min-h-5 text-sm">
        {opened &&
          (status === 'incomplete'
            ? 'Waiting for you to finish on the anchor’s page…'
            : 'The anchor is reviewing your details…')}
      </p>
      <button
        type="button"
        onClick={onCancel}
        className="text-secondary-text hover:text-primary-text mt-2 text-sm underline"
      >
        Cancel
      </button>
    </div>
  );
}
