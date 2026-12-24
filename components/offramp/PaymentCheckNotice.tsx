import type { PaymentCheckReason } from '@/lib/payment-check';

/** What we could not verify about an anchor, shown before the user may continue. */
export function PaymentCheckNotice({ reasons }: { reasons: PaymentCheckReason[] }) {
  if (reasons.length === 0) return null;
  return (
    <div role="alert" className="border-border bg-bg-sunken mb-4 rounded-lg border px-3 py-3">
      <p className="text-primary-text text-sm font-semibold">Before you continue</p>
      <ul className="text-secondary-text mt-1 space-y-1 text-sm">
        {reasons.map((reason) => (
          <li key={reason.code}>{reason.message}</li>
        ))}
      </ul>
    </div>
  );
}
