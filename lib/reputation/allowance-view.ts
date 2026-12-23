import {
  evaluateAllowance,
  loadAllowanceRecord,
  type AllowanceVerdict,
} from '@/lib/reputation/allowance';

export interface AllowanceCheckReason {
  code: string;
  ok: boolean;
  message: string;
}

export interface AllowanceCheckView {
  /** null when no verdict could be computed (no record, store or RPC unavailable). */
  passes: boolean | null;
  reasons: AllowanceCheckReason[];
  /** ISO timestamp of the record the verdict was computed from, or null. */
  checkedAt: string | null;
}

/** The three checks a verdict reports, and what to say when each one holds. */
const PASSING: { check: keyof AllowanceVerdict['checks']; code: string; message: string }[] = [
  { check: 'clean', code: 'ANCHOR_HEALTHY', message: 'the anchor answers its health checks' },
  { check: 'fresh', code: 'RECORD_FRESH', message: 'the record was checked recently' },
  { check: 'fairlyPriced', code: 'PRICE_ON_MARKET', message: 'the quote is close to the market' },
];

/** The same evaluator `intel.anchor.passes` uses, shaped for the anchor page. */
export async function loadAllowanceCheckView(anchorId: string): Promise<AllowanceCheckView> {
  try {
    const verdict = evaluateAllowance(anchorId, await loadAllowanceRecord(anchorId));
    if (!verdict.record) return { passes: null, reasons: [], checkedAt: null };

    return {
      passes: verdict.passes,
      reasons: [
        ...verdict.reasons.map((r) => ({ code: r.code, ok: false, message: r.detail })),
        ...PASSING.filter((p) => verdict.checks[p.check]).map((p) => ({
          code: p.code,
          ok: true,
          message: p.message,
        })),
      ],
      checkedAt: verdict.record.checkedAt,
    };
  } catch {
    // The page never fails because a verdict could not be computed.
    return { passes: null, reasons: [], checkedAt: null };
  }
}
