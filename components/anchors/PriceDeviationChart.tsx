import { Card } from '@/components/ui/Card';
import { Sparkline } from '@/components/ui/Sparkline';

export interface PriceDeviationPoint {
  observedAt: string;
  deviationBps: number;
}

export interface PriceDeviationChartProps {
  corridor: string;
  /** Recorded deviation points, oldest first. */
  points: PriceDeviationPoint[];
}

function signedPct(bps: number): string {
  const pct = bps / 100;
  const rounded = pct.toFixed(2);
  if (Number(rounded) === 0) return '0.00';
  return Number(rounded) > 0 ? `+${rounded}` : rounded;
}

function utcDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toISOString().slice(0, 10);
}

/**
 * Displays a 30-day price-vs-market deviation sparkline on the anchor page,
 * paired with a plain-text summary and a screen-reader-accessible data table
 * capped at the most recent 30 points.
 */
export function PriceDeviationChart({ corridor, points }: PriceDeviationChartProps) {
  const corridorLabel = corridor.toUpperCase();
  const hasTrend = points.length >= 2;
  const tablePoints = points.slice(-30);

  let minBps = 0;
  let maxBps = 0;
  let firstDate = '';
  let lastDate = '';

  if (hasTrend) {
    minBps = Math.min(...points.map((p) => p.deviationBps));
    maxBps = Math.max(...points.map((p) => p.deviationBps));
    firstDate = utcDate(points[0]!.observedAt);
    lastDate = utcDate(points[points.length - 1]!.observedAt);
  }

  return (
    <Card role="region" aria-labelledby="price-deviation-heading" className="space-y-3">
      <div>
        <h2 id="price-deviation-heading" className="text-primary-text text-lg font-semibold">
          Price vs market, last 30 days
        </h2>
        <p className="text-fg-muted font-mono text-xs">{corridorLabel}</p>
      </div>

      {hasTrend ? (
        <>
          <div className="overflow-x-auto">
            <Sparkline data={points.map((p) => p.deviationBps / 100)} width={320} height={48} />
          </div>
          <p className="text-secondary-text text-sm">
            Between {signedPct(minBps)}% and {signedPct(maxBps)}% from the market rate across{' '}
            {points.length} checks, from {firstDate} to {lastDate} (UTC).
          </p>
        </>
      ) : (
        <p className="text-secondary-text text-sm">Not enough price checks yet to draw a trend.</p>
      )}

      <table className="sr-only">
        <caption>Price deviation from market rate for {corridorLabel}</caption>
        <thead>
          <tr>
            <th scope="col">Date (UTC)</th>
            <th scope="col">Deviation (%)</th>
          </tr>
        </thead>
        <tbody>
          {tablePoints.map((point, index) => (
            <tr key={`${point.observedAt}-${index}`}>
              <td>{utcDate(point.observedAt)}</td>
              <td>{signedPct(point.deviationBps)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
