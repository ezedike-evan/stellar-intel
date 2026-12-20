import { NextResponse } from 'next/server';
import { getAnchorHealthLedger } from '@/lib/stellar/anchors';
import { getWebhookStore } from '@/lib/webhooks/store';
import { getLogger } from '@/lib/logger';
import {
  generateAnchorFeed,
  buildTransitionItems,
  FEED_TRANSITION_KINDS,
  FEED_TRANSITION_LIMIT,
  type FeedItem,
} from '@/lib/stellar/feed';
import type { WebhookEventKind } from '@/lib/webhooks/types';

export const dynamic = 'force-dynamic';

export async function GET() {
  const ledger = getAnchorHealthLedger();
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://stellar-intel.vercel.app';

  let transitions: FeedItem[] = [];
  try {
    const events = await getWebhookStore().listRecentEvents(
      FEED_TRANSITION_KINDS as readonly WebhookEventKind[],
      FEED_TRANSITION_LIMIT
    );
    transitions = buildTransitionItems(events, siteUrl);
  } catch (err) {
    getLogger('anchors.feed').warn({
      event: 'anchor_feed_events_failed',
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const feedXml = generateAnchorFeed(ledger, siteUrl, transitions);

  return new NextResponse(feedXml, {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=600',
    },
  });
}
