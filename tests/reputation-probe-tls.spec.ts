import { describe, expect, it, vi } from 'vitest';
import { InMemoryProbeStore, probeAllAnchorTls, probeTlsExpiry } from '@/lib/reputation/probe';
import { TLS_EXPIRY_WARN_DAYS } from '@/lib/reputation/thresholds';
import type { CertificateInfo } from '@/lib/reputation/tls';
import type { Anchor } from '@/types';

const cert = (daysRemaining: number, over: Partial<CertificateInfo> = {}) => ({
  readCertificate: async () => ({
    validTo: '2027-01-01T00:00:00.000Z',
    daysRemaining,
    authorized: true,
    authorizationError: null,
    ...over,
  }),
  now: () => 0,
});

const probe = (deps: Parameters<typeof probeTlsExpiry>[2]) =>
  probeTlsExpiry('a.example', new InMemoryProbeStore(), deps);

describe('probeTlsExpiry', () => {
  it('is reachable with plenty of time, and at exactly the threshold', async () => {
    expect(await probe(cert(90))).toMatchObject({ reachable: true, value: 90 });
    expect(await probe(cert(TLS_EXPIRY_WARN_DAYS))).toMatchObject({ reachable: true });
  });

  it('warns under the threshold', async () => {
    const sample = await probe(cert(13));
    expect(sample).toMatchObject({ reachable: false, failureType: 'tls' });
    expect(sample.error).toContain('expires in 13 days');
  });

  it('reports the anclap case as expired 22 days ago', async () => {
    const sample = await probe(cert(-22, { validTo: '2026-11-23T23:59:59.000Z' }));
    expect(sample.error).toContain('expired 22 days ago');
    expect(sample.value).toBe(-22);
  });

  it('flags an untrusted certificate', async () => {
    const sample = await probe(cert(200, { authorized: false, authorizationError: 'SELF_SIGNED' }));
    expect(sample).toMatchObject({ reachable: false, failureType: 'tls', value: 200 });
  });

  it('classifies a failed read', async () => {
    const sample = await probe({
      readCertificate: async () => {
        throw new Error('getaddrinfo ENOTFOUND a.example');
      },
    });
    expect(sample).toMatchObject({ reachable: false, value: null, failureType: 'dns' });
  });

  it('probes each distinct domain once', async () => {
    const readCertificate = vi.fn(cert(90).readCertificate);
    const anchors = [
      { id: 'a', homeDomain: 'a.example' },
      { id: 'b', homeDomain: 'x.example', serviceDomain: 'a.example' },
    ] as Anchor[];

    const samples = await probeAllAnchorTls(new InMemoryProbeStore(), { readCertificate }, anchors);

    expect(samples).toHaveLength(1);
    expect(readCertificate).toHaveBeenCalledTimes(1);
  });
});
