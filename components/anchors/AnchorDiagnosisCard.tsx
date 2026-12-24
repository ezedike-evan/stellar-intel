import { Badge } from '@/components/ui/Badge';
import type {
  AnchorDiagnosis,
  DiagnosisArea,
  DiagnosisConfidence,
  DiagnosisFinding,
  DiagnosisObservation,
  DiagnosisSide,
} from '@/lib/reputation/diagnosis';

const SIDE: Record<DiagnosisSide, { label: string; variant: 'danger' | 'warning' | 'info' }> = {
  anchor: { label: 'On the anchor’s side', variant: 'danger' },
  ours: { label: 'Probably on our side', variant: 'info' },
  unclear: { label: 'Cause not confirmed', variant: 'warning' },
};

const CONFIDENCE: Record<DiagnosisConfidence, string> = {
  confirmed: 'Confirmed from two locations.',
  repeated: 'Seen several times.',
  early: 'Seen only once or twice so far.',
};

const VANTAGE: Record<DiagnosisObservation['vantage'], string> = {
  nightly: 'Nightly check',
  production: 'Our server',
};

const AREA: Record<DiagnosisArea, string> = {
  site: 'Settings file (stellar.toml)',
  cashout: 'Cash-outs',
  price: 'Price quote',
};

const MAX_DETAIL = 180;

function formatUtc(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function Evidence({ seen }: { seen: DiagnosisObservation }) {
  const detail = seen.detail?.replace(/\s+/g, ' ').trim() ?? '';
  return (
    <li className="text-secondary-text text-sm">
      <span className="text-primary-text font-medium">{VANTAGE[seen.vantage]}</span>,{' '}
      <time dateTime={seen.checkedAt}>{formatUtc(seen.checkedAt)}</time>:{' '}
      {seen.ok ? 'passed' : `failed${seen.failures > 1 ? ` ${seen.failures} times in a row` : ''}`}
      {!seen.ok && detail && (
        <code className="text-fg-muted mt-1 block font-mono text-xs break-words">
          {detail.length > MAX_DETAIL ? `${detail.slice(0, MAX_DETAIL)}…` : detail}
        </code>
      )}
    </li>
  );
}

function Finding({ finding }: { finding: DiagnosisFinding }) {
  const side = SIDE[finding.side];
  return (
    <li className="border-border border-t pt-5 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h3 className="text-primary-text font-semibold text-pretty">
          {finding.title}
          {finding.corridor && ` (${finding.corridor.toUpperCase().replace('-', ' to ')})`}
        </h3>
        <Badge variant={side.variant}>{side.label}</Badge>
      </div>
      <p className="text-secondary-text mt-2 max-w-prose text-sm text-pretty">{finding.meaning}</p>
      <p className="text-secondary-text mt-2 text-sm">
        {CONFIDENCE[finding.confidence]}
        {finding.since && (
          <>
            {' '}
            Failing since at least{' '}
            <time dateTime={finding.since}>{finding.since.slice(0, 10)}</time>.
          </>
        )}
      </p>
      {finding.fix && (
        <p className="text-secondary-text mt-3 max-w-prose text-sm text-pretty">
          <span className="text-primary-text font-medium">How the anchor can fix it:</span>{' '}
          {finding.fix}
        </p>
      )}
      <h4 className="text-primary-text mt-4 text-sm font-medium">What we saw</h4>
      <ul className="mt-1 space-y-2">
        {finding.evidence.map((seen) => (
          <Evidence key={seen.vantage} seen={seen} />
        ))}
      </ul>
    </li>
  );
}

/** What is wrong at an anchor, in plain words, with the evidence behind it. */
export function AnchorDiagnosisCard({ diagnosis }: { diagnosis: AnchorDiagnosis }) {
  const { status, findings, covered, checkedAt } = diagnosis;
  return (
    <section
      aria-labelledby="diagnosis-heading"
      className="border-border bg-bg-subtle rounded-sm border p-6"
    >
      <h2 id="diagnosis-heading" className="text-primary-text text-lg font-semibold">
        What is working and what is not
      </h2>
      {status === 'problem' && (
        <ul className="mt-4 space-y-5">
          {findings.map((finding) => (
            <Finding key={`${finding.area}:${finding.corridor ?? ''}`} finding={finding} />
          ))}
        </ul>
      )}
      {status === 'ok' && (
        <ul className="text-secondary-text mt-3 space-y-1 text-sm">
          {(Object.keys(AREA) as DiagnosisArea[]).map((area) => (
            <li key={area}>
              {AREA[area]}: {covered.includes(area) ? 'no problem found' : 'no recent check'}
            </li>
          ))}
        </ul>
      )}
      {status === 'unknown' && (
        <p className="text-secondary-text mt-2 text-sm">
          We have no check from the last 48 hours, so we cannot say.
        </p>
      )}
      {checkedAt && (
        <p className="text-fg-muted mt-4 text-xs">
          Last checked <time dateTime={checkedAt}>{formatUtc(checkedAt)}</time>
        </p>
      )}
    </section>
  );
}
