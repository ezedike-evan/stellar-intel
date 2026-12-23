/**
 * lib/stellar/feed.ts
 *
 * Generates an RSS 2.0 feed of anchor health transitions (#1070).
 * Provides a machine-readable stream for automated monitoring and crawlers.
 */

import { ANCHORS } from '@/constants/anchors';
import { WEBHOOK_PAYLOAD_SCHEMAS } from '@/types/webhooks';
import type { AnchorHealthLedger } from '@/lib/stellar/anchors';
import type { WebhookEvent, WebhookEventKind } from '@/lib/webhooks/types';

export interface FeedItem {
  title: string;
  link: string;
  guid: string;
  pubDate: string;
  description: string;
  category: string;
}

/** Kinds of stored webhook events the feed renders as dated transition items. */
export const FEED_TRANSITION_KINDS = [
  'anchor.status_changed',
  'anchor.health_status_changed',
] as const;

/** Most recent transition events to render in the feed. */
export const FEED_TRANSITION_LIMIT = 50;

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildFeedItems(
  ledger: AnchorHealthLedger,
  siteUrl: string = 'https://stellar-intel.vercel.app'
): FeedItem[] {
  const base = siteUrl.replace(/\/+$/, '');
  const items: FeedItem[] = [];

  for (const [id, health] of Object.entries(ledger.anchors)) {
    const anchor = ANCHORS.find((a) => a.id.toLowerCase() === id.toLowerCase());
    const name = anchor ? anchor.name : id;
    const dateStr = health.lastCheckedAt ?? ledger.updatedAt ?? new Date().toISOString();
    const pubDate = new Date(dateStr).toUTCString();

    if (health.switchedOff) {
      const errorMsg = health.lastError
        ? ` Last error before it was switched off: ${health.lastError}.`
        : '';
      items.push({
        title: `[SWITCHED OFF] ${name} (${id}) is switched off`,
        link: `${base}/anchors/${id}`,
        guid: `${base}/anchors/${id}#switched-off`,
        pubDate,
        description: `${name} is switched off: Stellar Intel does not quote or route it and no longer checks it.${errorMsg}`,
        category: 'Switched off',
      });
    } else if (health.degraded) {
      const errorMsg = health.lastError ? ` Last error: ${health.lastError}.` : '';
      items.push({
        title: `[DEGRADED] ${name} (${id}) marked degraded`,
        link: `${base}/anchors/${id}`,
        guid: `${base}/anchors/${id}#degraded-${dateStr}`,
        pubDate,
        description: `${name} has reached ${health.consecutiveFailures} consecutive probe failures and is flagged degraded.${errorMsg}`,
        category: 'Degraded',
      });
    } else {
      items.push({
        title: `[OPERATIONAL] ${name} (${id}) operating normally`,
        link: `${base}/anchors/${id}`,
        guid: `${base}/anchors/${id}#operational-${dateStr}`,
        pubDate,
        description: `${name} is operational and passing health checks.`,
        category: 'Operational',
      });
    }
  }

  // Sort newest first
  items.sort((a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime());
  return items;
}

/**
 * Turns stored webhook events into dated feed items, one per anchor status or
 * health transition. Events outside `FEED_TRANSITION_KINDS` and events whose
 * payload fails its zod schema are skipped.
 */
export function buildTransitionItems(
  events: readonly WebhookEvent[],
  siteUrl: string = 'https://stellar-intel.vercel.app'
): FeedItem[] {
  const base = siteUrl.replace(/\/+$/, '');
  const items: FeedItem[] = [];

  for (const event of events) {
    const kind = event.kind as (typeof FEED_TRANSITION_KINDS)[number];
    if (!FEED_TRANSITION_KINDS.includes(kind)) continue;

    const schema = WEBHOOK_PAYLOAD_SCHEMAS[kind as WebhookEventKind];
    // anchor.status_changed has no schema yet (it ships in #2531), so a missing
    // schema is not a reason to skip; only a present schema may reject a payload.
    if (schema && !schema.safeParse(event.payload).success) continue;

    const payload = event.payload;
    const anchorId = String(payload['anchorId'] ?? '');
    const anchor = ANCHORS.find((a) => a.id.toLowerCase() === anchorId.toLowerCase());
    const name = anchor ? anchor.name : anchorId;

    if (kind === 'anchor.status_changed') {
      const from = payload['from'] as string | null;
      const to = String(payload['to'] ?? '');
      const checkedAt = payload['checkedAt'] as string | undefined;
      const uptimeBps = payload['uptimeBps'] as number | null;

      items.push({
        title: `[STATUS] ${name} (${anchorId}): ${from ?? 'new'} → ${to}`,
        link: `${base}/anchors/${anchorId}`,
        guid: `${base}/anchors/${anchorId}#status-${event.id}`,
        pubDate: new Date(checkedAt ?? event.createdAt).toUTCString(),
        description:
          `The published record status for ${name} (${anchorId}) moved from ${from ?? 'no earlier status'} to ${to}.` +
          (uptimeBps !== null ? ` Uptime in the window: ${uptimeBps / 100}%.` : ''),
        category: 'Status change',
      });
    } else {
      // anchor.health_status_changed
      const from = String(payload['from'] ?? '');
      const to = String(payload['to'] ?? '');
      const lastCheckedAt = payload['lastCheckedAt'] as string | null;
      const lastError = payload['lastError'] as string | null;

      items.push({
        title: `[HEALTH] ${name} (${anchorId}): ${from} → ${to}`,
        link: `${base}/anchors/${anchorId}`,
        guid: `${base}/anchors/${anchorId}#health-${event.id}`,
        pubDate: new Date(lastCheckedAt ?? event.createdAt).toUTCString(),
        description:
          `The nightly stellar.toml check moved from ${from} to ${to}.` +
          (lastError ? ` Last error: ${lastError}.` : ''),
        category: 'Health change',
      });
    }
  }

  // Sort newest first
  items.sort((a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime());
  return items;
}

export function generateAnchorFeed(
  ledger: AnchorHealthLedger,
  siteUrl: string = 'https://stellar-intel.vercel.app',
  transitions: FeedItem[] = []
): string {
  const base = siteUrl.replace(/\/+$/, '');
  const items = [...transitions, ...buildFeedItems(ledger, base)].sort(
    (a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime()
  );
  const lastBuildDate = ledger.updatedAt
    ? new Date(ledger.updatedAt).toUTCString()
    : new Date().toUTCString();

  const itemsXml = items
    .map(
      (item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.link)}</link>
      <guid isPermaLink="false">${escapeXml(item.guid)}</guid>
      <pubDate>${item.pubDate}</pubDate>
      <category>${escapeXml(item.category)}</category>
      <description>${escapeXml(item.description)}</description>
    </item>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Stellar Intel — Anchor Health Feed</title>
    <link>${base}/anchors</link>
    <description>Anchor status changes and current health across the Stellar fleet.</description>
    <language>en-us</language>
    <lastBuildDate>${lastBuildDate}</lastBuildDate>
    <atom:link href="${base}/anchors/feed.xml" rel="self" type="application/rss+xml"/>
${itemsXml}
  </channel>
</rss>`;
}
