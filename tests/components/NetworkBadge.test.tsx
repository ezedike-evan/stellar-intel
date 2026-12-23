import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { NetworkBadge } from '@/components/anchors/NetworkBadge';

describe('NetworkBadge', () => {
  it.each([
    ['mainnet', 'Mainnet'],
    ['testnet', 'Testnet'],
  ] as const)('labels %s', (network, label) => {
    render(<NetworkBadge network={network} />);
    expect(screen.getByText(label)).toBeTruthy();
  });
});
