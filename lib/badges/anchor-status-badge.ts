import type { AnchorHealth } from '@/lib/stellar/anchors';

// An embeddable status badge for an anchor, drawn from the nightly health ledger
// (#2533). Pure: no I/O, so the route stays a thin wrapper and the rules below
// are testable without a server.

export type BadgeStatus = 'working' | 'degraded' | 'down' | 'unknown';

/**
 * A check older than this is not evidence about today. The ledger is written
 * nightly, so 48 h tolerates one missed run before the badge stops claiming a
 * status it no longer knows.
 */
export const BADGE_STALE_AFTER_MS = 48 * 60 * 60 * 1000;

const LABEL_MAX_CHARS = 24;
const HEIGHT = 20;
const FONT = 'Verdana,Geneva,DejaVu Sans,sans-serif';

// The badge is loaded through `<img src>`, so it cannot see the host page's CSS
// variables or `currentColor`: its palette has to travel inside the SVG. These
// are the colours the badge is specified with, kept together in one place.
const LEFT_COLOUR = '#24292f';
const TEXT_COLOUR = '#ffffff';
const STATUS_COLOUR: Record<BadgeStatus, string> = {
  working: '#2e7d32',
  degraded: '#b26a00',
  down: '#c62828',
  unknown: '#6b7280',
};

/**
 * Maps a ledger entry to a badge status. First match wins:
 * no entry → unknown; `degraded` → down; a missing, unparsable or stale check →
 * unknown (the date is kept so a reader can see how old it is); then the last
 * check's outcome.
 */
export function badgeStatusFor(
  health: AnchorHealth | undefined,
  now: number
): { status: BadgeStatus; lastCheckedAt: string | null } {
  if (!health) return { status: 'unknown', lastCheckedAt: null };

  const lastCheckedAt = health.lastCheckedAt;
  if (health.degraded) return { status: 'down', lastCheckedAt };

  const checkedMs = lastCheckedAt === null ? Number.NaN : Date.parse(lastCheckedAt);
  if (Number.isNaN(checkedMs) || now - checkedMs > BADGE_STALE_AFTER_MS) {
    return { status: 'unknown', lastCheckedAt };
  }

  if (health.lastStatus === 'ok') return { status: 'working', lastCheckedAt };
  if (health.lastStatus === 'fail') return { status: 'degraded', lastCheckedAt };
  return { status: 'unknown', lastCheckedAt };
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncate(text: string): string {
  const chars = Array.from(text);
  return chars.length > LABEL_MAX_CHARS ? `${chars.slice(0, LABEL_MAX_CHARS - 1).join('')}…` : text;
}

const segmentWidth = (text: string): number => Math.round(Array.from(text).length * 6.5) + 12;

/** `YYYY-MM-DD` of a stored timestamp, or null when it cannot be read. */
function dayOf(lastCheckedAt: string | null): string | null {
  if (lastCheckedAt === null) return null;
  const ms = Date.parse(lastCheckedAt);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
}

/**
 * A two-part flat badge, 20 px high: the label on the left, the status and the
 * date of the last check on the right. Every piece of text is XML-escaped, and
 * the output has no script, link, external reference or `<foreignObject>`, so it
 * is safe as an `<img src>`.
 */
export function renderStatusBadge(input: {
  label: string;
  status: BadgeStatus;
  lastCheckedAt: string | null;
}): string {
  const left = truncate(input.label);
  const day = dayOf(input.lastCheckedAt);
  const right = day ? `${input.status} · ${day}` : input.status;

  const leftWidth = segmentWidth(left);
  const rightWidth = segmentWidth(right);
  const width = leftWidth + rightWidth;
  const aria = escapeXml(`${left}: ${right}`);

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${HEIGHT}" role="img" aria-label="${aria}">` +
    `<title>${aria}</title>` +
    `<rect width="${leftWidth}" height="${HEIGHT}" fill="${LEFT_COLOUR}"/>` +
    `<rect x="${leftWidth}" width="${rightWidth}" height="${HEIGHT}" fill="${STATUS_COLOUR[input.status]}"/>` +
    `<g fill="${TEXT_COLOUR}" font-family="${FONT}" font-size="11" text-anchor="middle">` +
    `<text x="${leftWidth / 2}" y="14">${escapeXml(left)}</text>` +
    `<text x="${leftWidth + rightWidth / 2}" y="14">${escapeXml(right)}</text>` +
    `</g></svg>`
  );
}
