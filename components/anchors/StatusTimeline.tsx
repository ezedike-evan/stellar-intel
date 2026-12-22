import { clsx } from 'clsx';
import type { TimelineDay, TimelineDayStatus } from '@/lib/reputation/status-timeline';

const STATUS_FILL: Record<TimelineDayStatus, string> = {
  healthy: 'bg-status-up',
  degraded: 'bg-status-unknown',
  down: 'bg-status-down',
  none: 'border border-border bg-transparent',
};

const LEGEND_ITEMS: ReadonlyArray<{ status: TimelineDayStatus; label: string }> = [
  { status: 'healthy', label: 'Healthy' },
  { status: 'degraded', label: 'Degraded' },
  { status: 'down', label: 'Down' },
  { status: 'none', label: 'Not probed' },
];

function formatDayLabel(day: TimelineDay): string {
  const datePart = day.partial ? `${day.date} (today so far)` : day.date;
  if (day.status === 'none') {
    return `${datePart}: not probed`;
  }
  return `${datePart}: ${day.status}, ${day.answered} of ${day.probes} probes answered`;
}

/**
 * 90-day strip of daily uptime status for an anchor, built from the probe ledger.
 * Server component; relies on theme tokens and never overflows at 360 px wide.
 */
export function StatusTimeline({ days }: { days: TimelineDay[] | null }) {
  if (days === null) {
    return (
      <section
        aria-labelledby="status-timeline-heading"
        className="border-border bg-bg-subtle rounded-sm border p-6"
      >
        <h2 id="status-timeline-heading" className="text-primary-text text-lg font-semibold">
          Status, last 90 days
        </h2>
        <p className="text-secondary-text mt-2 text-sm">
          No probe history is available for this anchor here.
        </p>
      </section>
    );
  }

  let healthy = 0;
  let degraded = 0;
  let down = 0;
  let none = 0;

  for (const day of days) {
    if (day.status === 'healthy') healthy += 1;
    else if (day.status === 'degraded') degraded += 1;
    else if (day.status === 'down') down += 1;
    else none += 1;
  }

  return (
    <section
      aria-labelledby="status-timeline-heading"
      className="border-border bg-bg-subtle rounded-sm border p-6"
    >
      <h2 id="status-timeline-heading" className="text-primary-text text-lg font-semibold">
        Status, last 90 days
      </h2>
      <p className="text-secondary-text mt-2 text-sm tabular-nums">
        {healthy} healthy · {degraded} degraded · {down} down · {none} not probed
      </p>

      <ol className="mt-4 flex gap-px">
        {days.map((day) => {
          const label = formatDayLabel(day);
          return (
            <li
              key={day.date}
              className={clsx('h-8 min-w-0 flex-1', STATUS_FILL[day.status])}
              aria-label={label}
              title={label}
            />
          );
        })}
      </ol>

      <div className="text-fg-muted mt-1 flex justify-between font-mono text-xs">
        <span>90 days ago</span>
        <span>today</span>
      </div>

      <dl className="text-secondary-text mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {LEGEND_ITEMS.map(({ status, label }) => (
          <div key={status} className="flex items-center gap-1.5">
            <dt>
              <span
                aria-hidden="true"
                className={clsx('inline-block h-2.5 w-2.5', STATUS_FILL[status])}
              />
            </dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
