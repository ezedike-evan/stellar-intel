'use client';

import { useState } from 'react';
import { notFound } from 'next/navigation';
import { StandingOrderForm } from '@/components/recurring/StandingOrderForm';
import { StandingOrderList } from '@/components/recurring/StandingOrderList';
import { isFlag } from '@/lib/flags';

/**
 * Standing orders (REC010): set one up, then pause, resume or cancel it. The
 * page exists only when NEXT_PUBLIC_RECURRING_INTENTS=on, and is not linked from
 * the header or footer until the feature ships.
 */
export default function RecurringPage() {
  if (!isFlag('recurringIntents')) notFound();
  return <StandingOrders />;
}

function StandingOrders() {
  // Remounting the list re-reads the stored ids, so a new order shows up at once.
  const [listVersion, setListVersion] = useState(0);

  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <h1 className="text-2xl font-bold text-primary-text">Standing orders</h1>
      <p className="mt-2 text-sm text-secondary-text">
        Sign once to set the corridor, amount, cap per period and the anchors you allow. Nothing is
        sent automatically: each payment still needs your signature when it is due.
      </p>

      <section aria-labelledby="new-standing-order" className="mt-8">
        <h2 id="new-standing-order" className="mb-4 text-lg font-semibold text-primary-text">
          New standing order
        </h2>
        <div className="rounded-xl border border-border bg-bg-sunken p-4 sm:p-6">
          <StandingOrderForm onCreated={() => setListVersion((v) => v + 1)} />
        </div>
      </section>

      <section aria-labelledby="your-standing-orders" className="mt-10">
        <h2 id="your-standing-orders" className="mb-4 text-lg font-semibold text-primary-text">
          Your standing orders
        </h2>
        <StandingOrderList key={listVersion} />
      </section>
    </div>
  );
}
