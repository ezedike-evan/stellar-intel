#!/usr/bin/env node
/**
 * Decides whether a nightly anchor-health ledger PR may merge itself (#2469).
 *
 * A routine night only moves streak counters and timestamps; that can land
 * unattended. A night where some anchor's `degraded` flag flips changes what
 * the site shows users (degraded anchors are hidden from corridor selectors),
 * so a person reviews it first.
 *
 *   node scripts/ledger-pr-guard.mjs --before <path> --after <path>
 *
 * Prints a Markdown list of degraded transitions. Exit codes:
 *   0  no transitions: safe to auto-merge
 *   3  at least one transition: leave for review
 *   1  unreadable or malformed input (message on stderr)
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Every anchor whose `degraded` flag differs between two parsed ledgers,
 * including anchors present on one side only (`from` or `to` is `null`).
 * Sorted by anchor id.
 */
export function degradedTransitions(before, after) {
  const a = before?.anchors ?? {};
  const b = after?.anchors ?? {};
  const ids = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  const transitions = [];
  for (const anchorId of ids) {
    const from = anchorId in a ? a[anchorId]?.degraded === true : null;
    const to = anchorId in b ? b[anchorId]?.degraded === true : null;
    if (from !== to) transitions.push({ anchorId, from, to });
  }
  return transitions;
}

/** A short Markdown list, one line per transition. */
export function formatTransitions(transitions) {
  return transitions
    .map(({ anchorId, from, to }) => `- \`${anchorId}\`: degraded ${from} -> ${to}`)
    .join('\n');
}

function readLedger(path) {
  const ledger = JSON.parse(readFileSync(path, 'utf8'));
  if (
    !ledger ||
    typeof ledger !== 'object' ||
    typeof ledger.anchors !== 'object' ||
    !ledger.anchors
  ) {
    throw new Error(`${path}: not a ledger (missing "anchors" object)`);
  }
  return ledger;
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const beforePath = arg('--before');
  const afterPath = arg('--after');
  if (!beforePath || !afterPath) {
    console.error('usage: ledger-pr-guard.mjs --before <path> --after <path>');
    return 1;
  }
  let before;
  let after;
  try {
    before = readLedger(beforePath);
    after = readLedger(afterPath);
  } catch (err) {
    console.error(`ledger-pr-guard: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  const transitions = degradedTransitions(before, after);
  if (transitions.length === 0) return 0;
  console.log(formatTransitions(transitions));
  return 3;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  process.exit(main(process.argv.slice(2)));
}
