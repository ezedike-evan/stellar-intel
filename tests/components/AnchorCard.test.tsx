import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AnchorCard } from '@/components/anchors/AnchorCard';
import type { Anchor } from '@/types';

function makeAnchor(seps: NonNullable<Anchor['seps']>): Anchor {
  return {
    id: 'test-anchor',
    name: 'Test Anchor',
    homeDomain: 'test.example.com',
    corridors: [],
    assetCode: 'USDC',
    assetIssuer: 'GTEST',
    seps,
  };
}

describe('AnchorCard', () => {
  it('labels a mainnet anchor', () => {
    render(<AnchorCard anchor={makeAnchor(['sep24'])} />);

    expect(screen.getByText('Mainnet')).toBeInTheDocument();
  });

  it('renders a SEP-31 badge when the anchor advertises sep31', () => {
    render(<AnchorCard anchor={makeAnchor(['sep24', 'sep31', 'sep38'])} />);

    expect(screen.getByText('SEP-31')).toBeInTheDocument();
    expect(screen.getByText('SEP-24')).toBeInTheDocument();
    expect(screen.getByText('SEP-38')).toBeInTheDocument();
  });

  it('omits SEP-31 when the anchor does not advertise it', () => {
    render(<AnchorCard anchor={makeAnchor(['sep24'])} />);

    expect(screen.queryByText('SEP-31')).not.toBeInTheDocument();
    expect(screen.getByText('SEP-24')).toBeInTheDocument();
  });

  it('renders Routable badge and role label for an anchor that serves corridors over SEP-6 or SEP-24', () => {
    const anchor = {
      id: 'test-anchor',
      name: 'Test Anchor',
      homeDomain: 'test.example.com',
      corridors: ['usdc-ngn'],
      seps: ['sep24'],
    } as unknown as Anchor;

    render(<AnchorCard anchor={anchor} />);

    expect(screen.getByText('Routable')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /scorecard/i })).toHaveAttribute(
      'href',
      '/anchors/test-anchor'
    );
  });

  it('renders Watch-only badge when the anchor has corridors but no SEP-6 or SEP-24 rail', () => {
    const anchor = {
      id: 'test-anchor',
      name: 'Test Anchor',
      homeDomain: 'test.example.com',
      corridors: ['usdc-ngn'],
      seps: ['sep31'],
    } as unknown as Anchor;

    render(<AnchorCard anchor={anchor} />);

    expect(screen.queryByText('Routable')).not.toBeInTheDocument();
    expect(screen.getByText('Watch-only')).toBeInTheDocument();
  });

  it('renders none routed when the anchor has empty corridors', () => {
    const anchor = {
      id: 'test-anchor',
      name: 'Test Anchor',
      homeDomain: 'test.example.com',
      corridors: [],
      seps: ['sep24'],
    } as unknown as Anchor;

    render(<AnchorCard anchor={anchor} />);

    expect(screen.queryByText('Routable')).not.toBeInTheDocument();
    expect(screen.getByText('none routed')).toBeInTheDocument();
  });
});
