import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryProbeStore, classifyFailure, probeAnchor } from '@/lib/reputation/probe';
import type { ProbeFailureType } from '@/types/reputation';
import fixtureFile from './fixtures/anchor-failures/failures.json';
import { probeDomain } from '../scripts/validate-anchors.mjs';

// The four ways real anchors have failed, pinned through both health paths: the
// five-minute probe (which classifies the error string) and the nightly validator
// (which records a short reason). A refactor of error handling must not file a
// certificate fault as "unknown". Nothing here touches the network.

type FetchStub =
  | { kind: 'status'; status: number }
  | { kind: 'throw'; name: string; causeCode?: string }
  | { kind: 'body'; file: string };

interface Failure {
  name: string;
  probeError: string;
  fetch: FetchStub;
}

const FIXTURE_DIR = join(__dirname, 'fixtures', 'anchor-failures');
const failures = fixtureFile.failures as Failure[];

/** What the five-minute probe must call each failure. */
const FAILURE_TYPE: Record<string, ProbeFailureType> = {
  'html-toml': 'integrity',
  'expired-cert': 'tls',
  timeout: 'timeout',
  'http-403': 'http',
};

/** What the nightly validator records for each, with and without a SEP-24 requirement. */
const NIGHTLY: Record<string, { requiresSep24: boolean; ok: boolean; error: string | null }[]> = {
  'html-toml': [
    // The nightly validator does not parse TOML: a 2xx body is only searched for
    // TRANSFER_SERVER_SEP0024. Integrity is the five-minute toml-integrity probe's job.
    { requiresSep24: true, ok: false, error: 'missing TRANSFER_SERVER_SEP0024 (SEP-24)' },
    { requiresSep24: false, ok: true, error: null },
  ],
  'expired-cert': [{ requiresSep24: false, ok: false, error: 'TypeError:CERT_HAS_EXPIRED' }],
  timeout: [{ requiresSep24: false, ok: false, error: 'AbortError' }],
  'http-403': [{ requiresSep24: false, ok: false, error: 'HTTP 403' }],
};

const NOW = 1_800_000_000_000;
const clock = () => NOW;

function stubFetch(stub: FetchStub): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      switch (stub.kind) {
        case 'status':
          return { ok: false, status: stub.status, text: async () => '' };
        case 'body': {
          const body = readFileSync(join(FIXTURE_DIR, stub.file), 'utf8');
          return { ok: true, status: 200, text: async () => body };
        }
        case 'throw': {
          const err = new Error(`fetch failed (${stub.name})`);
          err.name = stub.name;
          if (stub.causeCode) (err as Error & { cause?: unknown }).cause = { code: stub.causeCode };
          throw err;
        }
      }
    })
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('anchor failure fixtures', () => {
  it('covers exactly the four failure types the issue names, and says where each came from', () => {
    expect(failures.map((f) => f.name)).toEqual([
      'html-toml',
      'expired-cert',
      'timeout',
      'http-403',
    ]);
    for (const f of failures) {
      expect(Object.keys(fixtureFile._source)).toContain(f.name);
    }
    expect(readFileSync(join(FIXTURE_DIR, 'html-toml.html'), 'utf8')).toMatch(/^<!doctype html>/i);
  });

  describe.each(failures)('$name', (failure) => {
    const expected = FAILURE_TYPE[failure.name]!;

    it(`classifies the probe error as ${expected}`, () => {
      expect(classifyFailure(failure.probeError)).toBe(expected);
    });

    it('is recorded by the five-minute probe as an unreachable sample of that type', async () => {
      const store = new InMemoryProbeStore();

      const sample = await probeAnchor('fixture.example', store, {
        fetchToml: async () => ({ ok: false, error: failure.probeError }),
        now: clock,
      });

      expect(sample).toMatchObject({
        domain: 'fixture.example',
        reachable: false,
        failureType: expected,
        error: failure.probeError,
      });
      expect(store.samples('fixture.example')).toHaveLength(1);
      expect(store.samples('fixture.example')[0]).toMatchObject({
        reachable: false,
        failureType: expected,
      });
    });

    it('classifies the same way when the fetch throws instead of returning', async () => {
      const store = new InMemoryProbeStore();

      const sample = await probeAnchor('fixture.example', store, {
        fetchToml: async () => {
          throw new Error(failure.probeError);
        },
        now: clock,
      });

      expect(sample.reachable).toBe(false);
      expect(sample.failureType).toBe(expected);
      expect(store.samples()).toHaveLength(1);
    });

    for (const want of NIGHTLY[failure.name]!) {
      it(`is recorded by the nightly validator as ${want.ok ? 'ok' : `"${want.error}"`} (requiresSep24: ${want.requiresSep24})`, async () => {
        stubFetch(failure.fetch);

        const result = await probeDomain('fixture.example', want.requiresSep24);

        expect(result.ok).toBe(want.ok);
        expect(result.error).toBe(want.error);
        expect(global.fetch).toHaveBeenCalledTimes(1);
      });
    }
  });

  it('still files a parse error as integrity when a URL inside it contains "ssl"', () => {
    const error =
      'stellar.toml is invalid - Parsing error on line 12, column 8: Unexpected character: "<" near https://uploads-ssl.webflow.com/x/logo.png';

    expect(classifyFailure(error)).toBe('integrity');
    // a hostname inside a URL is never read as a TLS fault on its own either
    expect(classifyFailure('Request to https://uploads-ssl.webflow.com/x failed')).not.toBe('tls');
  });
});
