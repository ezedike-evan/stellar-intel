import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { marked } from 'marked';
import { PROSE_CLASSES } from '@/lib/prose';
import { describeCadence, loadProbeCadence } from '@/lib/reputation/cadence';
import { tryGetReputationStore } from '@/lib/reputation/store';

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://stellar-intel.vercel.app';
const TITLE = 'Methodology — Stellar Intel';
const DESCRIPTION =
  'Understand how Stellar Intel evaluates anchor reputation, corridor performance, and recent outcomes.';

export const revalidate = 3600;

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    type: 'website',
    title: TITLE,
    description: DESCRIPTION,
    url: new URL('/methodology', SITE_URL).toString(),
    images: [
      {
        url: new URL('/opengraph-image', SITE_URL).toString(),
        width: 1200,
        height: 630,
        alt: 'Stellar Intel — a public health record for Stellar off-ramp anchors',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: TITLE,
    description: DESCRIPTION,
  },
};

// Renders docs/ANCHOR_REPUTATION.md directly rather than duplicating its
// content in this component, so the doc stays the single source of truth —
// editing it is the only way to update this page.
function renderMethodologyDoc(): string {
  const source = readFileSync(join(process.cwd(), 'docs/ANCHOR_REPUTATION.md'), 'utf-8');
  return marked.parse(source, { async: false });
}

async function cadenceText(): Promise<{ sentence: string; lastSweepAt: string | null }> {
  const unavailable = {
    sentence:
      'Cadence is measured from the probe ledger, which is not available in this environment.',
    lastSweepAt: null,
  };
  try {
    const store = tryGetReputationStore();
    if (!store) return unavailable;
    const cadence = await loadProbeCadence(store);
    return { sentence: describeCadence(cadence), lastSweepAt: cadence.lastSweepAt };
  } catch {
    return unavailable;
  }
}

// Shared with /terms so both markdown-rendered pages look identical.
export default async function MethodologyPage() {
  const html = renderMethodologyDoc();
  const cadence = await cadenceText();

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <div className={PROSE_CLASSES} dangerouslySetInnerHTML={{ __html: html }} />
      <section aria-labelledby="probe-cadence-heading" className={PROSE_CLASSES}>
        <h2 id="probe-cadence-heading">How often anchors are actually checked</h2>
        <p>{cadence.sentence}</p>
        {cadence.lastSweepAt && (
          <p>
            Last sweep: <time dateTime={cadence.lastSweepAt}>{cadence.lastSweepAt}</time>
          </p>
        )}
      </section>
      <section aria-labelledby="quotes-estimates-heading" className={PROSE_CLASSES}>
        <h2 id="quotes-estimates-heading">Quotes, estimates and what actually lands</h2>
        <p>
          A <strong>firm</strong> quote is requested from an anchor&apos;s SEP-38 quote server
          during a withdrawal, when the anchor runs one, and binds the anchor until it expires. The
          rates in the comparison table are <strong>indicative</strong> and not a promise. An
          indicative rate is either the anchor&apos;s own SEP-38 price or an estimate Stellar Intel
          computes from the anchor&apos;s published fees and a reference price; the row&apos;s
          details say which.
        </p>
        <p>
          The reference price answers &ldquo;what is one unit of this asset worth in the local
          currency&rdquo;. USDC is treated as exactly 1 USD and converted with the open.er-api
          USD&rarr;fiat rate. A fiat-pegged asset (for example NGNC&rarr;NGN) uses the open.er-api
          rate between its peg and the local currency. Any other asset uses the midpoint of the best
          bid and ask on the SDEX order book against USDC, then the same USD&rarr;fiat rate. If a
          side of the book is empty or the spread is wider than 5%, no price is shown rather than a
          bad one.
        </p>
        <p>
          What actually landed is measured from the anchor&apos;s own transaction record as{' '}
          <code>amount_out / amount_in</code> (fees included). A second figure,{' '}
          <code>amount_out / (amount_in &minus; amount_fee)</code>, strips the fee out when the
          anchor reports it.
        </p>
        <p>
          Before the wallet is asked to sign a withdrawal, the anchor&apos;s own{' '}
          <code>amount_out</code> estimate is compared with a minimum-receive floor. The floor is
          the selected rate&apos;s expected net amount less <code>MIN_RECEIVE_TOLERANCE</code>,
          which is 2%. If the anchor now estimates less than the floor, the payment is blocked and
          the user is told both figures. If the anchor gives no estimate, the flow continues and the
          final amount is set by the anchor. A firm quote is held to the same floor before the
          anchor&apos;s withdrawal window opens.
        </p>
        <p>
          An anchor&apos;s SEP-38 price or firm quote is checked before it is used. It must be for
          the amount asked, include <code>total_price</code> and the fee, and agree with itself
          under the SEP-38 price formulas within rounding, for example{' '}
          <code>sell_amount = total_price × buy_amount</code>. A firm quote must also name the two
          assets asked for. These checks show that an answer is consistent, not that its rate is a
          good one.
        </p>
        <p>
          A price that fails is not shown or ranked. The anchor can still appear with an estimate
          from its published fees, and can still be chosen. A firm quote that fails stops the
          withdrawal before the anchor&apos;s withdrawal window opens.
        </p>
      </section>
    </div>
  );
}
