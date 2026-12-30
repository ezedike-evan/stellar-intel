import Link from 'next/link';
import type { RateFailure } from '@/lib/stellar/rate-failure';

/** Who has no usable price on a corridor and why, each linked to the evidence. */
export function AnchorFailureList({ failures }: { failures: readonly RateFailure[] }) {
  return (
    <ul className="divide-border divide-y text-sm">
      {failures.map((failure, i) => (
        <li key={`${failure.anchorId}-${i}`} className="py-2.5 first:pt-0 last:pb-0">
          <Link
            href={`/anchors/${failure.anchorId}`}
            className="text-primary-text focus-visible:ring-accent font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none"
          >
            {failure.anchorName}
          </Link>
          <p className="text-secondary-text mt-0.5 text-pretty">
            {failure.title}.{failure.ours && ' This one is on our side.'}
          </p>
        </li>
      ))}
    </ul>
  );
}
