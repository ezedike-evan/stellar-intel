import { describe, it, expect } from 'vitest';
import { ANCHORS } from '@/constants/anchors';
import { domainToAnchorIdForNetwork, probeRowsForNetwork } from '@/lib/reputation/network-filter';

describe('network filter', () => {
  it('maps only testnet domains for testnet', () => {
    const map = domainToAnchorIdForNetwork('testnet');
    expect(map['testanchor.stellar.org']).toBe('testnet-testanchor');
    expect(map['broken-anchor.invalid']).toBe('testnet-broken-anchor');
    for (const anchor of ANCHORS) expect(map[anchor.homeDomain.toLowerCase()]).toBeUndefined();
    expect(domainToAnchorIdForNetwork('mainnet')['broken-anchor.invalid']).toBeUndefined();
  });

  it('splits probe rows, counting an unknown domain as mainnet', () => {
    const cowrie = ANCHORS.find((a) => a.id === 'cowrie')!;
    const rows = [
      { domain: 'testanchor.stellar.org' },
      { domain: cowrie.serviceDomain ?? cowrie.homeDomain },
      { domain: 'stellar.mykobo.co' },
    ];
    expect(probeRowsForNetwork(rows, 'testnet')).toEqual([rows[0]]);
    expect(probeRowsForNetwork(rows, 'mainnet')).toEqual([rows[1], rows[2]]);
  });
});
