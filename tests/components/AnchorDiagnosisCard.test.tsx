import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AnchorDiagnosisCard } from '@/components/anchors/AnchorDiagnosisCard';
import { diagnoseArea, type AnchorDiagnosis } from '@/lib/reputation/diagnosis';

const base: AnchorDiagnosis = {
  anchorId: 'example',
  status: 'ok',
  findings: [],
  covered: ['site'],
  checkedAt: '2026-12-24T11:29:46.605Z',
};

const seen = {
  ok: false,
  checkedAt: '2026-12-24T11:29:46.605Z',
  since: '2026-12-03T08:00:00.000Z',
};

describe('AnchorDiagnosisCard', () => {
  it('shows the fault, whose side it is on, the evidence and the fix', () => {
    const finding = diagnoseArea('site', [
      { ...seen, vantage: 'nightly', detail: 'stellar.toml is a web page (HTML)', failures: 21 },
      { ...seen, vantage: 'production', detail: '<!DOCTYPE html>', failures: 90 },
    ])!;
    render(<AnchorDiagnosisCard diagnosis={{ ...base, status: 'problem', findings: [finding] }} />);

    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('replaced by a web page');
    expect(screen.getByText('On the anchor’s side')).toBeInTheDocument();
    expect(screen.getByText(/Confirmed from two locations/)).toHaveTextContent('2026-12-03');
    expect(screen.getByText(/failed 21 times in a row/)).toBeInTheDocument();
    expect(screen.getByText('How the anchor can fix it:')).toBeInTheDocument();
  });

  it('offers the anchor no fix when the fault is probably ours', () => {
    const finding = diagnoseArea('cashout', [
      { ...seen, vantage: 'nightly', ok: true, detail: null, failures: 0 },
      { ...seen, vantage: 'production', detail: 'HTTP 403', failures: 9 },
    ])!;
    render(<AnchorDiagnosisCard diagnosis={{ ...base, status: 'problem', findings: [finding] }} />);

    expect(screen.getByText('Probably on our side')).toBeInTheDocument();
    expect(screen.queryByText('How the anchor can fix it:')).not.toBeInTheDocument();
  });

  it('does not claim to have checked what it has not', () => {
    render(<AnchorDiagnosisCard diagnosis={base} />);
    expect(screen.getByText('Settings file (stellar.toml): no problem found')).toBeInTheDocument();
    expect(screen.getByText('Cash-outs: no recent check')).toBeInTheDocument();
  });

  it('says so when nothing recent is known', () => {
    render(
      <AnchorDiagnosisCard
        diagnosis={{ ...base, status: 'unknown', covered: [], checkedAt: null }}
      />
    );
    expect(screen.getByText(/we cannot say/)).toBeInTheDocument();
  });
});
