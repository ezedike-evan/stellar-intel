import Link from 'next/link';
import { Badge } from '@/components/ui/Badge';
import type { AllowanceCheckView } from '@/lib/reputation/allowance-view';

function verdictBadge(passes: boolean | null) {
  if (passes === null) return <Badge variant="warning">No record yet</Badge>;
  return passes ? (
    <Badge variant="success">Passes now</Badge>
  ) : (
    <Badge variant="danger">Fails now</Badge>
  );
}

export function AllowanceCheckBadge({ view }: { view: AllowanceCheckView }) {
  const reasons = [...view.reasons].sort((a, b) => Number(a.ok) - Number(b.ok));

  return (
    <section
      aria-labelledby="allowance-check-heading"
      className="border-border bg-bg-subtle rounded-sm border p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="allowance-check-heading" className="text-primary-text text-lg font-semibold">
          Allowance check
        </h2>
        {verdictBadge(view.passes)}
      </div>

      {reasons.length > 0 && (
        <ul className="mt-4 space-y-2">
          {reasons.map((reason) => (
            <li key={reason.code} className="text-secondary-text flex items-baseline gap-3 text-sm">
              {/* A word, so colour is never the only signal. */}
              <span className="font-mono text-xs">{reason.ok ? 'Pass' : 'Fail'}</span>
              <span>{reason.message}</span>
            </li>
          ))}
        </ul>
      )}

      <p className="text-fg-muted mt-4 text-xs">
        {view.checkedAt ? (
          <>
            Record checked <time dateTime={view.checkedAt}>{view.checkedAt}</time>
          </>
        ) : (
          'The record has not been checked yet.'
        )}
      </p>
      <p className="text-secondary-text mt-3 max-w-prose text-sm text-pretty">
        The app runs this check before every cash-out, and an agent can call it before it pays this
        anchor.{' '}
        <Link
          href="/methodology"
          className="text-primary-text focus-visible:ring-accent focus-visible:ring-offset-background rounded-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
        >
          How the record is scored
        </Link>
      </p>
    </section>
  );
}
