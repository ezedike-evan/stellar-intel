import { getReputationStore, ReputationStoreUnavailableError } from '@/lib/reputation/store';
import type { Anchor } from '@/types';

export interface TlsExpiryView {
  daysRemaining: number;
  checkedAt: string;
}

/** The newest recorded days-left value for the anchor's domain, or null. */
export async function loadTlsExpiry(
  anchor: Pick<Anchor, 'homeDomain' | 'serviceDomain'>
): Promise<TlsExpiryView | null> {
  try {
    const rows = await getReputationStore().queryProbeSamples(
      anchor.serviceDomain ?? anchor.homeDomain,
      { kind: 'tls-expiry' }
    );
    // Oldest first; a failed read has no value and says nothing about expiry.
    const latest = rows.findLast((row) => row.value != null);
    return latest ? { daysRemaining: latest.value!, checkedAt: latest.probedAt } : null;
  } catch (err) {
    if (err instanceof ReputationStoreUnavailableError) return null;
    throw err;
  }
}
