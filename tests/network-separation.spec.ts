/**
 * @vitest-environment node
 *
 * Testnet anchors must stay out of everything that enumerates mainnet anchors.
 */
import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { ANCHORS, ANCHOR_HOME_DOMAINS, registryStats } from '@/constants/anchors';
import { TESTNET_ANCHORS } from '@/constants/testnet-anchors';
import { getAnchorById, getTrackedAnchors } from '@/lib/stellar/anchors';
import { isAllowedAnchorHost } from '@/lib/api/anchor-allowlist';
import { generateStaticParams } from '@/app/anchors/[id]/page';
import sitemap from '@/app/sitemap';
import { GET as census } from '@/app/api/v1/anchors/census/route';
import { GET as anchorHealth } from '@/app/api/v1/anchors/[id]/health/route';
import { InMemoryReputationStore } from '@/lib/reputation/store';
import { loadAnchorHealth } from '@/lib/reputation/health';
import { loadProbeCoverageReport } from '@/lib/reputation/probeCoverage';
import { domainToAnchorIdForNetwork, probeRowsForNetwork } from '@/lib/reputation/network-filter';
import { aggregateProbeSignals } from '@stellarintel/publisher';
import { buildCensus } from '../scripts/anchor-survey.mjs';

const ids = TESTNET_ANCHORS.map((a) => a.id);
const domains = TESTNET_ANCHORS.map((a) => a.homeDomain);

describe('network separation', () => {
  it('keeps testnet anchors out of the registry', () => {
    expect(registryStats().anchors).toBe(ANCHORS.length);
    expect(getTrackedAnchors().map((a) => a.id)).toEqual(ANCHORS.map((a) => a.id));
    for (const id of ids) {
      expect(ANCHOR_HOME_DOMAINS).not.toHaveProperty(id);
      expect(() => getAnchorById(id)).toThrow();
    }
  });

  it('builds no mainnet page or sitemap entry for them', async () => {
    expect(generateStaticParams().map((p) => p.id)).toEqual(ANCHORS.map((a) => a.id));
    for (const { url } of await sitemap()) {
      for (const id of ids) expect(url).not.toContain(id);
    }
  });

  it('does not allow their hosts to be fetched for mainnet', () => {
    for (const domain of domains) expect(isAllowedAnchorHost(domain)).toBe(false);
  });

  it('leaves them out of the census', async () => {
    const res = await census(new NextRequest('http://localhost/api/v1/anchors/census'));
    const body = await res.text();
    for (const domain of domains) expect(body).not.toContain(domain);
  });

  it('never matches a surveyed testnet domain to a registered anchor', () => {
    const result = { domain: domains[0], sep24: true, sep10: true, withdrawAssets: ['USDC'] };
    const { rows } = buildCensus([result], ANCHORS, '2026-12-22T00:00:00.000Z');
    for (const row of rows) expect(row.registeredAnchorId).toBeNull();
  });

  const cowrie = ANCHORS.find((a) => a.id === 'cowrie')!;
  const rows = [...domains, cowrie.serviceDomain ?? cowrie.homeDomain].map((domain) => ({
    domain,
    kind: 'uptime' as const,
    corridor: null,
    reachable: true,
    latencyMs: 1,
    failureType: null,
    error: null,
    probedAt: new Date().toISOString(),
  }));

  async function seededStore() {
    const store = new InMemoryReputationStore();
    for (const row of rows) await store.recordProbeSample(row);
    return store;
  }

  it('reports health and probe coverage for mainnet anchors only', async () => {
    const health = await loadAnchorHealth(await seededStore());
    expect([...health.keys()].sort()).toEqual(ANCHORS.map((a) => a.id).sort());
    for (const entry of health.values()) expect(entry.network).toBe('mainnet');

    const coverage = await loadProbeCoverageReport(await seededStore());
    const covered = JSON.stringify(coverage.anchors);
    for (const id of ids) expect(covered).not.toContain(id);
  });

  it('splits probe rows and publisher signals by network', () => {
    const mainnet = probeRowsForNetwork(rows, 'mainnet');
    expect(mainnet.map((r) => r.domain)).toEqual([rows.at(-1)!.domain]);
    expect(probeRowsForNetwork(rows, 'testnet').map((r) => r.domain)).toEqual(domains);

    const map = domainToAnchorIdForNetwork('mainnet');
    for (const domain of domains) expect(map).not.toHaveProperty([domain]);

    const { signals } = aggregateProbeSignals(mainnet, { domainToAnchorId: map });
    expect(signals.length).toBeGreaterThan(0);
    for (const signal of signals) {
      expect(signal.anchorId.startsWith('testnet-')).toBe(false);
      expect(domains).not.toContain(signal.anchorId);
    }
  });

  it('has no default health record for a testnet id', async () => {
    for (const id of ids) {
      const res = await anchorHealth(
        new NextRequest(`http://localhost/api/v1/anchors/${id}/health`),
        { params: Promise.resolve({ id }) }
      );
      expect(res.status).toBe(404);
    }
  });
});
