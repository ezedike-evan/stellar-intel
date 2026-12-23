import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AnchorProfile, type AnchorProfileData } from '@/components/offramp/AnchorProfile';

const BASE_DATA: AnchorProfileData = {
  id: 'my-anchor',
  name: 'My Anchor',
  homeDomain: 'myanchor.com',
  role: 'routable',
  score: 0.95,
  sampleSize: 50,
  corridors: [],
  history: [],
  disputes: [],
  oracleTxId: null,
  refunds: null,
};

afterEach(() => vi.unstubAllEnvs());

describe('AnchorProfile network labels', () => {
  it('shows the anchor network and where the record is published', () => {
    vi.stubEnv('NEXT_PUBLIC_ORACLE_RECORD_NETWORK', '');
    render(<AnchorProfile data={{ ...BASE_DATA, network: 'mainnet' }} />);

    expect(screen.getByText('Mainnet')).toBeInTheDocument();
    expect(screen.getByText('Health record published on Stellar testnet.')).toBeInTheDocument();
  });
});
