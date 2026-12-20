import { afterEach, describe, expect, it } from 'vitest';
import { generateAnchorFeed, buildFeedItems, buildTransitionItems } from '@/lib/stellar/feed';
import { GET } from '@/app/anchors/feed.xml/route';
import {
  InMemoryWebhookStore,
  _setWebhookStore,
  getWebhookStore,
  type WebhookStore,
} from '@/lib/webhooks/store';
import { makeWebhookEvent } from '@/lib/webhooks/events';
import type { WebhookEventKind } from '@/lib/webhooks/types';
import type { AnchorHealthLedger } from '@/lib/stellar/anchors';

const MOCK_LEDGER: AnchorHealthLedger = {
  thresholdNights: 3,
  updatedAt: '2026-08-30T12:00:00.000Z',
  anchors: {
    moneygram: {
      consecutiveFailures: 0,
      degraded: false,
      lastCheckedAt: '2026-08-30T12:00:00.000Z',
      lastStatus: 'ok',
      lastError: null,
    },
    anclap: {
      consecutiveFailures: 3,
      degraded: true,
      lastCheckedAt: '2026-08-30T12:00:00.000Z',
      lastStatus: 'fail',
      lastError: 'TypeError:ENOTFOUND',
    },
  },
};

const SITE_URL = 'https://stellar-intel.vercel.app';

function statusEvent(overrides: Record<string, unknown> = {}): ReturnType<typeof makeWebhookEvent> {
  return makeWebhookEvent(
    'anchor.status_changed' as WebhookEventKind,
    {
      anchorId: 'moneygram',
      from: null,
      to: 'active',
      checkedAt: '2026-08-31T08:00:00.000Z',
      uptimeBps: null,
      ...overrides,
    } as never
  );
}

function healthEvent(overrides: Record<string, unknown> = {}): ReturnType<typeof makeWebhookEvent> {
  return makeWebhookEvent('anchor.health_status_changed', {
    anchorId: 'anclap',
    from: 'healthy',
    to: 'degraded',
    lastCheckedAt: '2026-08-31T09:00:00.000Z',
    lastError: 'stellar.toml returned HTTP 503',
    ...overrides,
  });
}

function intentCreatedEvent(): ReturnType<typeof makeWebhookEvent> {
  return makeWebhookEvent('intent.created', {
    intentHash: '0'.repeat(64),
    direction: 'offramp',
    corridorId: 'usdc-ngn',
    anchorId: 'cowrie',
    quoteId: null,
    amount: '100',
    sourceAsset: 'USDC',
    destinationAsset: 'NGN',
  });
}

describe('buildTransitionItems', () => {
  it('renders an anchor.status_changed event as a [STATUS] item dated from checkedAt', () => {
    const event = statusEvent();
    const items = buildTransitionItems([event], SITE_URL);

    expect(items).toHaveLength(1);
    expect(items[0]!.category).toBe('Status change');
    expect(items[0]!.title).toBe('[STATUS] MoneyGram (moneygram): new → active');
    expect(items[0]!.guid).toBe(`${SITE_URL}/anchors/moneygram#status-${event.id}`);
    expect(items[0]!.pubDate).toBe(new Date('2026-08-31T08:00:00.000Z').toUTCString());
    expect(items[0]!.description).toContain(
      'The published record status for MoneyGram (moneygram) moved from no earlier status to active.'
    );
  });

  it('renders an anchor.health_status_changed event as a [HEALTH] item including lastError', () => {
    const event = healthEvent();
    const items = buildTransitionItems([event], SITE_URL);

    expect(items).toHaveLength(1);
    expect(items[0]!.category).toBe('Health change');
    expect(items[0]!.title).toBe('[HEALTH] Anclap (anclap): healthy → degraded');
    expect(items[0]!.guid).toBe(`${SITE_URL}/anchors/anclap#health-${event.id}`);
    expect(items[0]!.description).toContain(
      'The nightly stellar.toml check moved from healthy to degraded.'
    );
    expect(items[0]!.description).toContain(' Last error: stellar.toml returned HTTP 503.');
    expect(items[0]!.pubDate).toBe(new Date('2026-08-31T09:00:00.000Z').toUTCString());
  });

  it('skips events outside the transition kinds and payloads that fail their schema', () => {
    const items = buildTransitionItems(
      [
        intentCreatedEvent(),
        statusEvent({ uptimeBps: 9500 }),
        healthEvent({ lastError: 123 as unknown as string }),
      ],
      SITE_URL
    );

    expect(items).toHaveLength(1);
    expect(items[0]!.category).toBe('Status change');
  });

  it('uses the anchor id as the name when the anchor is not in the registry', () => {
    const event = statusEvent({ anchorId: 'no-such-anchor' });
    const items = buildTransitionItems([event], SITE_URL);

    expect(items[0]!.title).toContain('no-such-anchor');
    expect(items[0]!.link).toBe(`${SITE_URL}/anchors/no-such-anchor`);
  });
});

describe('generateAnchorFeed with transitions', () => {
  it('puts a newer transition before the older ledger items', () => {
    const items = generateAnchorFeed(MOCK_LEDGER, SITE_URL, [
      buildTransitionItems([statusEvent()], SITE_URL)[0]!,
    ]);
    const xml = items;

    expect(xml).toContain('[STATUS]');
    const statusIndex = xml.indexOf('[STATUS]');
    const operationalIndex = xml.indexOf('[OPERATIONAL]');
    expect(statusIndex).toBeGreaterThanOrEqual(0);
    expect(operationalIndex).toBeGreaterThan(statusIndex);
  });

  it('escapes < in a health transition lastError', () => {
    const event = healthEvent({ lastError: 'TypeError: <boom>' });
    const items = buildTransitionItems([event], SITE_URL);
    const xml = generateAnchorFeed(MOCK_LEDGER, SITE_URL, items);

    expect(xml).toContain('Last error: TypeError: &lt;boom&gt;.');
    expect(xml).not.toMatch(/Last error: TypeError: <boom>\./);
  });
});

describe('GET /anchors/feed.xml', () => {
  afterEach(() => {
    _setWebhookStore(null);
  });

  it('returns 200 with [STATUS] when the store has a recent status event', async () => {
    _setWebhookStore(new InMemoryWebhookStore());
    const event = statusEvent();
    await getWebhookStore().recordEvent(event);

    const res = await GET();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('[STATUS]');
    expect(text).toContain(`#status-${event.id}`);
  });

  it('still renders the ledger items when the event store rejects', async () => {
    const failingStore = {
      listRecentEvents: async () => {
        throw new Error('store down');
      },
    } as unknown as WebhookStore;
    _setWebhookStore(failingStore);

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/rss+xml');
    const text = await res.text();
    expect(text).toContain('<rss version="2.0"');
    expect(text).toContain('[OPERATIONAL]');
  });
});

describe('Anchor Status RSS Feed (#1070)', () => {
  it('builds feed items for each anchor with accurate categories and descriptions', () => {
    const items = buildFeedItems(MOCK_LEDGER, SITE_URL);
    expect(items).toHaveLength(2);

    const degradedItem = items.find((i) => i.category === 'Degraded');
    expect(degradedItem).toBeDefined();
    expect(degradedItem?.title).toContain('[DEGRADED]');
    expect(degradedItem?.description).toContain('TypeError:ENOTFOUND');
    expect(degradedItem?.guid).toContain('anclap');

    const operationalItem = items.find((i) => i.category === 'Operational');
    expect(operationalItem).toBeDefined();
    expect(operationalItem?.title).toContain('[OPERATIONAL]');
    expect(operationalItem?.guid).toContain('moneygram');
  });

  it('generates valid RSS 2.0 XML', () => {
    const xml = generateAnchorFeed(MOCK_LEDGER, SITE_URL);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<rss version="2.0"');
    expect(xml).toContain('<channel>');
    expect(xml).toContain('<title>Stellar Intel — Anchor Health Feed</title>');
    expect(xml).toContain('<atom:link');
    expect(xml).toContain('</channel>');
    expect(xml).toContain('</rss>');
  });

  it('GET /anchors/feed.xml returns 200 with application/rss+xml content-type', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/rss+xml');
    const text = await res.text();
    expect(text).toContain('<rss version="2.0"');
  });
});
