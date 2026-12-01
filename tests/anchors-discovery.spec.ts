import { StellarToml } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { discoverAnchorsForCorridor } from '@/lib/stellar/anchors';
import { _clearTomlCache } from '@/lib/stellar/sep1';

// These specs pin registry behaviour, not tonight's outages: the nightly ledger
// can flag any anchor degraded, which hides it from its corridors.
vi.mock('@/constants/anchor-health.json', () => ({
  default: { thresholdNights: 3, updatedAt: '2026-01-01T00:00:00.000Z', anchors: {} },
}));

const tomlFor = (domain: string) => ({
  TRANSFER_SERVER_SEP0024: `https://${domain}/sep24`,
  WEB_AUTH_ENDPOINT: `https://${domain}/auth`,
  SIGNING_KEY: 'GABCDEF',
  CURRENCIES: [{ code: 'USDC' }],
});

beforeEach(() => {
  _clearTomlCache();
  vi.restoreAllMocks();
});

describe('discoverAnchorsForCorridor', () => {
  it('returns successful ngnt-ngn anchor resolutions with populated endpoints', async () => {
    vi.spyOn(StellarToml.Resolver, 'resolve').mockImplementation((domain) => {
      if (domain === 'stellar.moneygram.com') {
        return Promise.reject(new Error('not available'));
      }

      return Promise.resolve(tomlFor(String(domain)) as never);
    });

    const result = await discoverAnchorsForCorridor('ngnt-ngn');
    const ids = result.map((anchor) => anchor.id);

    expect(ids).toEqual(['cowrie']);
    expect(result).toEqual([
      expect.objectContaining({
        id: 'cowrie',
        TRANSFER_SERVER_SEP0024: 'https://api.cowrie.exchange/sep24',
        WEB_AUTH_ENDPOINT: 'https://api.cowrie.exchange/auth',
      }),
    ]);
  });

  it('returns successful ngnc-ngn anchor resolutions with populated endpoints', async () => {
    vi.spyOn(StellarToml.Resolver, 'resolve').mockImplementation((domain) => {
      return Promise.resolve(tomlFor(String(domain)) as never);
    });

    const result = await discoverAnchorsForCorridor('ngnc-ngn');
    const ids = result.map((anchor) => anchor.id);

    expect(ids).toEqual(['ngnc']);
    expect(result).toEqual([
      expect.objectContaining({
        id: 'ngnc',
        TRANSFER_SERVER_SEP0024: 'https://ngnc.online/sep24',
        WEB_AUTH_ENDPOINT: 'https://ngnc.online/auth',
      }),
    ]);
  });

  it('omits failed anchors instead of throwing', async () => {
    vi.spyOn(StellarToml.Resolver, 'resolve').mockRejectedValue(new Error('timeout'));

    await expect(discoverAnchorsForCorridor('usdc-ngn')).resolves.toEqual([]);
  });

  it('validates the discovered corridor asset, not the anchor primary asset', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const LOOKALIKE = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const ARST_ISSUER = 'GCSAZVWXZKWS4XS223M5F54H2B6XPIIXZZGP7KEAIU6YSL5HDRGCI3DG';
    vi.spyOn(StellarToml.Resolver, 'resolve').mockImplementation((domain) =>
      Promise.resolve({
        ...tomlFor(String(domain)),
        // latamex's primary asset (ARST) is fine; its secondary asset (BRLT) is an impostor.
        CURRENCIES: [
          { code: 'ARST', issuer: ARST_ISSUER },
          { code: 'BRLT', issuer: LOOKALIKE },
        ],
      } as never)
    );

    await discoverAnchorsForCorridor('arst-ars');
    expect(warn).not.toHaveBeenCalled();

    await discoverAnchorsForCorridor('brlt-brl');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('latamex advertises a look-alike BRLT issuer');
    expect(warn.mock.calls[0]?.[0]).toContain(LOOKALIKE);
  });
});
