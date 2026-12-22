import { describe, it } from 'vitest';
import fc from 'fast-check';
import { composite, weightedComposite } from '@/lib/reputation/composite';

// Ported line for line from `contracts/reputation/src/score.rs::compute_composite_bps`.
const CONTRACT_MAX_BPS = 10_000n;
const CONTRACT_NORM_SETTLE_SECONDS = 300n;
const CONTRACT_MIN_SETTLE_SECONDS = 1n;

function clampBps(value: bigint): bigint {
  if (value < 0n) return 0n;
  if (value > CONTRACT_MAX_BPS) return CONTRACT_MAX_BPS;
  return value;
}

function normalizeSettleSeconds(settleSecondsP50: bigint): bigint {
  return settleSecondsP50 < CONTRACT_MIN_SETTLE_SECONDS
    ? CONTRACT_MIN_SETTLE_SECONDS
    : settleSecondsP50;
}

function contractCompositeBps(fillBps: bigint, slipBps: bigint, settle: bigint): bigint {
  const fillRateBps = clampBps(fillBps);
  const slippageBps = clampBps(slipBps);
  const settleSeconds = normalizeSettleSeconds(settle);

  if (fillRateBps === 0n) {
    return 0n;
  }

  const effectiveFillBps = fillRateBps * (CONTRACT_MAX_BPS - slippageBps);
  const numerator = effectiveFillBps * CONTRACT_NORM_SETTLE_SECONDS;
  const denominator = CONTRACT_MAX_BPS * settleSeconds;

  if (denominator === 0n) {
    return 0n;
  }

  return clampBps((numerator + denominator / 2n) / denominator);
}

const fractionArb = fc.double({ min: 0, max: 1, noNaN: true });
const finiteArb = fc.double({ noNaN: true, noDefaultInfinity: true });
const bpsArb = fc.integer({ min: -5000, max: 15000 });
const settleArb = fc.integer({ min: 0, max: 100_000 });
const validBpsArb = fc.integer({ min: 0, max: 10_000 });
const positiveSettleArb = fc.integer({ min: 1, max: 100_000 });

const RUNS = { numRuns: 500 } as const;

describe('composite property tests', () => {
  it('composite is non-decreasing in fillRate and non-increasing in slippage and settleSeconds', () => {
    fc.assert(
      fc.property(fractionArb, fractionArb, fractionArb, settleArb, (f1, f2, slippage, settle) => {
        const [low, high] = f1 <= f2 ? [f1, f2] : [f2, f1];
        return (
          composite({ fillRate: low, slippage, settleSeconds: settle }) <=
          composite({ fillRate: high, slippage, settleSeconds: settle })
        );
      }),
      RUNS
    );

    fc.assert(
      fc.property(fractionArb, fractionArb, fractionArb, settleArb, (fillRate, s1, s2, settle) => {
        const [low, high] = s1 <= s2 ? [s1, s2] : [s2, s1];
        return (
          composite({ fillRate, slippage: low, settleSeconds: settle }) >=
          composite({ fillRate, slippage: high, settleSeconds: settle })
        );
      }),
      RUNS
    );

    fc.assert(
      fc.property(fractionArb, fractionArb, settleArb, settleArb, (fillRate, slippage, t1, t2) => {
        const [low, high] = t1 <= t2 ? [t1, t2] : [t2, t1];
        return (
          composite({ fillRate, slippage, settleSeconds: low }) >=
          composite({ fillRate, slippage, settleSeconds: high })
        );
      }),
      RUNS
    );
  });

  it('composite is 0 when fillRate is 0 or slippage is 1', () => {
    fc.assert(
      fc.property(fractionArb, settleArb, (slippage, settleSeconds) => {
        return composite({ fillRate: 0, slippage, settleSeconds }) === 0;
      }),
      RUNS
    );

    fc.assert(
      fc.property(fractionArb, settleArb, (fillRate, settleSeconds) => {
        return composite({ fillRate, slippage: 1, settleSeconds }) === 0;
      }),
      RUNS
    );
  });

  it('composite with settleSeconds <= 1 equals composite with settleSeconds = 1', () => {
    fc.assert(
      fc.property(
        fractionArb,
        fractionArb,
        fc.double({ min: -10_000, max: 1, noNaN: true }),
        (fillRate, slippage, settleSeconds) => {
          return (
            composite({ fillRate, slippage, settleSeconds }) ===
            composite({ fillRate, slippage, settleSeconds: 1 })
          );
        }
      ),
      RUNS
    );
  });

  it('weightedComposite is in [0, 1] with at most 4 decimal places for any finite inputs', () => {
    fc.assert(
      fc.property(finiteArb, finiteArb, finiteArb, (fillRate, settleSeconds, slippage) => {
        const x = weightedComposite(fillRate, settleSeconds, slippage);
        return x >= 0 && x <= 1 && Math.round(x * 1e4) / 1e4 === x;
      }),
      RUNS
    );
  });

  it('weightedComposite is non-decreasing in fill and non-increasing in settle and slippage', () => {
    fc.assert(
      fc.property(finiteArb, finiteArb, finiteArb, finiteArb, (f1, f2, settle, slippage) => {
        const [low, high] = f1 <= f2 ? [f1, f2] : [f2, f1];
        return (
          weightedComposite(low, settle, slippage) <= weightedComposite(high, settle, slippage)
        );
      }),
      RUNS
    );

    fc.assert(
      fc.property(finiteArb, finiteArb, finiteArb, finiteArb, (fill, t1, t2, slippage) => {
        const [low, high] = t1 <= t2 ? [t1, t2] : [t2, t1];
        return weightedComposite(fill, low, slippage) >= weightedComposite(fill, high, slippage);
      }),
      RUNS
    );

    fc.assert(
      fc.property(finiteArb, finiteArb, finiteArb, finiteArb, (fill, settle, s1, s2) => {
        const [low, high] = s1 <= s2 ? [s1, s2] : [s2, s1];
        return weightedComposite(fill, settle, low) >= weightedComposite(fill, settle, high);
      }),
      RUNS
    );
  });

  it('contractCompositeBps is in [0, 10000], 0 when clamped fill is 0, and non-decreasing in fill', () => {
    fc.assert(
      fc.property(bpsArb, bpsArb, settleArb, (fillBps, slipBps, settle) => {
        const res = contractCompositeBps(BigInt(fillBps), BigInt(slipBps), BigInt(settle));
        if (res < 0n || res > 10_000n) return false;
        if (fillBps <= 0 && res !== 0n) return false;
        return true;
      }),
      RUNS
    );

    fc.assert(
      fc.property(bpsArb, bpsArb, bpsArb, settleArb, (f1, f2, slipBps, settle) => {
        const [low, high] = f1 <= f2 ? [f1, f2] : [f2, f1];
        return (
          contractCompositeBps(BigInt(low), BigInt(slipBps), BigInt(settle)) <=
          contractCompositeBps(BigInt(high), BigInt(slipBps), BigInt(settle))
        );
      }),
      RUNS
    );
  });

  it('contractCompositeBps matches rounded clamped TypeScript composite within +-1 bps', () => {
    fc.assert(
      fc.property(validBpsArb, validBpsArb, positiveSettleArb, (fillBps, slipBps, settle) => {
        const onChain = Number(
          contractCompositeBps(BigInt(fillBps), BigInt(slipBps), BigInt(settle))
        );
        const offChain = Math.min(
          10_000,
          Math.round(
            composite({
              fillRate: fillBps / 1e4,
              slippage: slipBps / 1e4,
              settleSeconds: settle,
            }) * 1e4
          )
        );
        return Math.abs(onChain - offChain) <= 1;
      }),
      RUNS
    );
  });
});
