import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AnchorProfile, type AnchorProfileData } from '@/components/offramp/AnchorProfile';

function profile(overrides: Partial<AnchorProfileData> = {}): AnchorProfileData {
  return {
    id: 'moneygram',
    name: 'MoneyGram',
    homeDomain: 'stellar.moneygram.com',
    role: 'watch-only',
    score: null,
    sampleSize: 0,
    corridors: [],
    history: [],
    disputes: [],
    oracleTxId: null,
    refunds: null,
    ...overrides,
  } as AnchorProfileData;
}

describe('AnchorProfile role', () => {
  it('renders Watch-only badge and its description when role is watch-only', () => {
    render(<AnchorProfile data={profile()} />);

    expect(screen.getByText('Watch-only')).toBeInTheDocument();
    expect(
      screen.getByText('Probed for the health record. Never quoted or routed.')
    ).toBeInTheDocument();
    expect(screen.queryByText('Routable')).not.toBeInTheDocument();
  });

  it('renders Routable badge and its description when role is routable', () => {
    render(<AnchorProfile data={profile({ role: 'routable' })} />);

    expect(screen.getByText('Routable')).toBeInTheDocument();
    expect(
      screen.getByText('Quoted and routed for cash-outs, and probed for the health record.')
    ).toBeInTheDocument();
    expect(screen.queryByText('Watch-only')).not.toBeInTheDocument();
  });

  it('renders neither badge nor description when no role is set', () => {
    const noRole = { ...profile() } as unknown as AnchorProfileData;
    delete (noRole as any).role;

    render(<AnchorProfile data={noRole} />);

    expect(screen.queryByText('Routable')).not.toBeInTheDocument();
    expect(screen.queryByText('Watch-only')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Probed for the health record. Never quoted or routed.')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Quoted and routed for cash-outs, and probed for the health record.')
    ).not.toBeInTheDocument();
  });
});
