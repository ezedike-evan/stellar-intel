import { CORRIDORS } from '@/constants/anchors';
import type { Anchor } from '@/types';

/** The payout currencies switched off for this anchor, or null when nothing is. */
export function retiredWithdrawalAssets(anchor: Anchor): string | null {
  const codes = (anchor.retiredCorridors ?? []).map(
    (id) => CORRIDORS.find((corridor) => corridor.id === id)?.to ?? id.toUpperCase()
  );
  return codes.length > 0 ? [...new Set(codes)].join(', ') : null;
}

/** Why an anchor's withdrawal is switched off, with the page the claim comes from. */
export function RetiredWithdrawalNotice({ anchor }: { anchor: Anchor }) {
  const assets = retiredWithdrawalAssets(anchor);
  if (assets === null) return null;

  return (
    <aside
      aria-labelledby="withdrawal-off-heading"
      className="border-status-down/40 bg-bg-subtle rounded-2xl border p-6"
    >
      <h2 id="withdrawal-off-heading" className="text-status-down text-lg font-semibold">
        {`${assets} withdrawal is switched off`}
      </h2>
      <p className="text-secondary-text mt-2 max-w-prose text-sm text-pretty">
        {anchor.retiredNotice}
      </p>
      {anchor.retiredSourceUrl && (
        <a
          href={anchor.retiredSourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary-text focus-visible:ring-accent hover:text-accent mt-3 inline-flex min-h-11 items-center rounded-sm text-sm font-medium underline underline-offset-4 transition-colors focus-visible:ring-2 focus-visible:outline-none"
        >
          {anchor.retiredSourceLabel ?? `Read ${anchor.name}' notice`}
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      )}
    </aside>
  );
}
