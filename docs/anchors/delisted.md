# Delisted anchors

**Last reviewed:** 2026-12-30

Anchors removed from [`constants/anchors.ts`](../../constants/anchors.ts) because
they stopped serving the rails they were registered for. Each entry records why,
the evidence, what it was registered as, and what has to be true before it goes
back, so the follow-up can be done without rediscovering any of it.

This is different from [`exclusions.md`](./exclusions.md), which lists domains
that never had transfer rails. Everything here once did.

A delisting removes the registry entry and, where the anchor was the only one on
a corridor, moves the corridor into `V11_CORRIDOR_IDS` so it stays resolvable
for lookups but is hidden from selectors. `constants/anchor-health.json` keeps
the old ledger row until the nightly job rewrites it.

## How to re-list

1. Confirm the condition in the entry's **Re-list when** line from a normal
   network, not only from CI: the nightly runner is a datacenter IP and some
   anchors put a WAF in front of `/info`.
2. Restore the registry entry from the **Was** line, and remove the corridor
   from `V11_CORRIDOR_IDS` if the anchor is its only server.
3. Restore the spec in `tests/anchors.<id>.spec.ts` to its positive form, the
   onramp fixture in `tests/fixtures/onramp/`, the SEP-38 capture entry in
   `tests/fixtures/sep38/capability-capture.json`, and the `ALLOWLIST` entry in
   `scripts/check-registry.mjs`.
4. Run `npm run emit-llms-full`: the registry count appears in generated copy.

## Open follow-ups

| Anchor     | Delisted   | Corridor | Follow up                                                                                   |
| ---------- | ---------- | -------- | ------------------------------------------------------------------------------------------- |
| Bitnovo    | 2026-10-25 | usdc-eur | Check whether `stellar.bitnovo.com` serves 200 again                                        |
| FinClusive | 2026-10-25 | usdc-usd | Check whether the `api.finclusive.com` cert was renewed                                     |
| MyKobo     | 2026-09-06 | usdc-eur | Watched (watch-only entry); route again only when a transfer server that resolves is listed |

Contacting the operator is the only way any of these come back. None is fixable
from our side.

## Switched off, still registered

An anchor can keep its registry entry while a corridor it served is switched off.
The lane moves from `corridors` to `retiredCorridors`, with `retiredNotice` and
`retiredSourceUrl` saying why. Nothing quotes, routes or starts it, and records
already made about it (outcomes, disputes, SLA, price history, transaction
status) still read. A corridor left with no anchor also goes into
`V11_CORRIDOR_IDS`, as after a delisting. Use this rather than a delisting when users may still need
those records.

### nTokens (`ntokens`, `ntokens.com`), corridor `brl-brl`

- **Switched off:** 2026-11-30
- **Why:** [nTokens' own site](https://ntokens.com/) says "Critical Information:
  BRL Discontinued": withdrawal for fiat reais is not ensured after 1 January
  2026, and BRL balances on Stellar are subject to administrative costs,
  clawbacks and conversion to XLM.
- **Why health checks did not catch it:** on 2026-11-30
  `https://ntokens-box.bpventures.us/sep24/info` still reported BRL withdraw
  enabled (`fee_percent` 20), and the TOML still listed BRL as `status = "live"`.
  The health ledger reads endpoints, not an operator's announcements, so it keeps
  recording the anchor as `ok`.
- **What is refused:** quotes and routes on `brl-brl` (UI, REST, GraphQL, MCP),
  the SEP-6 withdraw and KYC proxy for nTokens hosts, SEP-10 `client_domain`
  co-signing for nTokens, and new or due standing orders.
- **Turn back on when:** nTokens' site states again that BRL is redeemable for
  reais. An enabled `/info` alone is not enough.

### Health checks switched off too

Where an anchor's own endpoints cannot be probed at all, it also gets
`healthChecksOff: true`, so its failing checks stop turning the nightly integrity
run and the live anchor tests red for something nobody on our side can fix.
nTokens does not have it: its endpoints answer, so it keeps being probed.

What `healthChecksOff` does, and what it does not:

- The nightly TOML probe (`scripts/anchor-domains.mjs`), the hourly and nightly
  ledger probe (`scripts/validate-anchors.mjs`) and the live anchor test
  (`tests/live/anchor-toml.live.spec.ts`) skip the anchor **and name it** in
  every report: `switched off, not probed`. A skipped test shows as skipped, not
  as passed.
- Its ledger entry in `constants/anchor-health.json` is kept, not pruned: the last
  real observation (when, how many nights, why) stays as it was, marked
  `"switchedOff": true`. `GET /api/v1/anchors/:id/health` returns
  `switchedOff: true` for it, and the status feed lists it as
  `[SWITCHED OFF]`. Nothing refreshes it, so it is old by design.
- It is never counted in the failing or degraded totals of an alert, so a
  switched-off anchor cannot raise one.
- It changes nothing for any other anchor. Every other anchor is probed exactly
  as before, with the same thresholds.
- It is one line in the registry. Delete `healthChecksOff` and the next run probes
  the anchor again and overwrites the kept entry.

The registry check refuses `healthChecksOff` on an anchor that has no
`retiredCorridors`, so a skipped check always sits next to the reason shown to
users.

### Anclap (`anclap`, `api.anclap.com`), corridors `ars-ars` and `pen-pen`

- **Switched off:** 2026-12-01, when it was registered as `anclap.com`.
- **Watched again:** 2026-12-30, as a watch-only anchor at `api.anclap.com`. Its
  health is checked and shown. Withdrawals stay off.
- **Why it was switched off:** the TLS certificate of `anclap.com` expired on
  2026-11-23 (`notAfter` 23 Nov 2026 23:59:59 GMT, still expired on 2026-12-30),
  so no client can verify that host. The ledger recorded 25 failed nights,
  `TypeError:CERT_HAS_EXPIRED`.
- **Why the domain changed:** on Horizon, the ARS and PEN issuer accounts both
  have `home_domain` `api.anclap.com`. That host serves its own `stellar.toml`
  on a certificate valid to 2027-06-12, lists the same two issuers, and signs
  SEP-10 challenges for `api.anclap.com`. On 2026-12-30 its SEP-24 `/info` listed
  deposit and withdraw enabled for ARS and PEN.
- **What is refused:** quotes and routes on `ars-ars` and `pen-pen` (UI, REST,
  GraphQL, MCP), the SEP-6 withdraw and KYC proxy for `api.anclap.com`, SEP-10
  `client_domain` co-signing for `api.anclap.com`, and new or due standing orders.
  `GET /api/rates/ars-ars` answers with no rate and an `errors` entry that names
  Anclap as switched off. `anclap.com` is no longer a registered host, so requests
  naming it are rejected as unknown. Argentina is still served by Latamex.
- **Health checks:** on since 2026-12-30.
- **Was:** corridors `ars-ars` and `pen-pen`, `seps` `sep6` and `sep24`, ARS
  issuer `GCYE7C77EB5AWAA25R5XMWNI2EDOKTTFTTPZKM2SR5DI4B4WFD52DARS` (PEN issuer
  `GA4TDPNUCZPTOHB3TKUYMDCRVATXKEADH7ZEYEBWJKQKE2UBFCYNBPEN`).
- **Turn withdrawals back on when:** a real ARS or PEN withdrawal has been seen to
  arrive. An `/info` that says enabled is not enough. Then delete `watchOnly`,
  `retiredCorridors`, `retiredNotice`, `retiredSourceUrl` and
  `retiredSourceLabel` from the entry, restore
  `corridors: ['ars-ars', 'pen-pen']`, remove `ars-ars` and `pen-pen` from
  `V11_CORRIDOR_IDS`, and run `npm run emit-llms-full`.

### PeraHub (`perahub`, `stellar.perahub.com.ph`), corridor `usdc-php`

- **Switched off:** 2026-12-01
- **Why:** `stellar.perahub.com.ph` answers HTTP 403 to every check we run. The
  ledger has it degraded for 27 nights running. It offers SEP-31 only
  (`DIRECT_PAYMENT_SERVER`), and SEP-31 is never routed here: receiving on it
  needs a bilateral sending-anchor agreement we do not have. So it was only ever
  tracked, and can no longer be observed.
- **What changed in the registry:** `usdc-php` moved from `sep31Corridors` to
  `retiredCorridors`, so the registry says the lane is off rather than tracked.
  `usdc-php` stays defined in `CORRIDORS`, so lookups still resolve.
- **What is refused:** the same as for Anclap, on the `stellar.perahub.com.ph`
  host.
- **Health checks:** off (`healthChecksOff`). Alert issues #2346 and #2352 were
  open for it.
- **Turn back on when:** `https://stellar.perahub.com.ph/.well-known/stellar.toml`
  answers 200 from a normal network. Delete the `retired*` fields and
  `healthChecksOff`, and restore `sep31Corridors: ['usdc-php']`.

### MoneyGram (`moneygram`, `stellar.moneygram.com`), corridors `usdc-ngn`, `usdc-kes`, `usdc-ghs`, `usdc-mxn` and `usdc-brl`

- **Switched off:** 2026-12-25
- **Why:** `https://stellar.moneygram.com/.well-known/stellar.toml` no longer
  serves a TOML. On 2026-12-08 it answered HTTP 200 with `content-type: text/html`
  (`last-modified: Wed, 02 Dec 2026 21:23:48 GMT`), a page that says:

  > Your wallet app is using an older version of MoneyGram Ramps that is no
  > longer supported. Please contact your wallet provider and ask them to update
  > to the latest version of MoneyGram Ramps.

  With no TOML there is no `SIGNING_KEY`, `WEB_AUTH_ENDPOINT` or
  `TRANSFER_SERVER_SEP0024` to trust, so no quote comes back. On production,
  `GET /api/rates/usdc-ngn`, `usdc-kes`, `usdc-ghs` and `usdc-mxn` returned no
  rate, with MoneyGram as the only error, and the tables were empty. The ledger
  probe recorded MoneyGram `ok` on 2026-12-01 and `fail` on every nightly run
  since 2026-12-03, most recently on 2026-12-25 (`stellar.toml is a web page (HTML)`).
  Its old SEP-24 `/info`
  (`https://stellar.moneygram.com/stellaradapterservice/sep24/info`) still
  answered JSON on 2026-12-08, but a transfer server that its own TOML no longer
  names cannot be trusted.

- **What is refused:** quotes and routes on all five lanes (UI, REST, GraphQL,
  MCP), on-ramp deposit estimates, SEP-10 `client_domain` co-signing for
  `stellar.moneygram.com`, and new or due standing orders.
  `GET /api/rates/usdc-ngn` (and `usdc-kes`, `usdc-ghs`, `usdc-mxn`), the GraphQL
  `rates` query and `GET /api/v1/onramp/quote` answer with no rate and an
  `errors` entry that names MoneyGram as switched off. `usdc-brl` is still served
  by the other anchors on it, and lists MoneyGram as switched off next to them.
  `usdc-ngn`, `usdc-kes`, `usdc-ghs` and `usdc-mxn` have no other anchor, so they
  are in `V11_CORRIDOR_IDS` and out of the selectors.
- **Health checks:** off (`healthChecksOff`). Its ledger entry keeps the last real
  observation, the nightly run of 2026-12-25.
- **Was:** corridors `usdc-ngn`, `usdc-kes`, `usdc-ghs`, `usdc-mxn` and
  `usdc-brl`, `seps` `sep10` and `sep24`, `sep10ClientDomain: true`, USDC
  (canonical issuer), SEP-24 at
  `https://stellar.moneygram.com/stellaradapterservice/sep24`.
- **Not in scope:** integrating the new MoneyGram Ramps. That is a new
  integration, not a turn-back-on.
- **Turn back on when:** `https://stellar.moneygram.com/.well-known/stellar.toml`
  is a TOML again, from a normal network, that names a SEP-24 transfer server
  whose `/info` lists USDC withdraw enabled. Then delete `retiredCorridors`,
  `retiredNotice`, `retiredSourceUrl`, `retiredSourceLabel` and `healthChecksOff`
  from the entry, put the five lanes back in `corridors`, remove `usdc-ngn`,
  `usdc-kes`, `usdc-ghs` and `usdc-mxn` from `V11_CORRIDOR_IDS`, and run
  `npm run emit-llms-full`.

**Not covered here:** Latamex (`latamex`) stays registered, routed and probed. Its
allowlist and the HTTP 403 it returns to some checks are a separate decision.

## Bitnovo (`bitnovo`, `stellar.bitnovo.com`)

- **Delisted:** 2026-10-25
- **Why:** the whole host answers HTTP 502 from its proxy, `/.well-known/stellar.toml`
  and the SEP-24 `/info` included. The nightly probe recorded the 502 on every
  run for 13 nights, and the health ledger carried `degraded: true` with
  `consecutiveFailures: 12` before the delisting. SEP-24 cannot be reached.
- **Evidence:** `curl -i https://stellar.bitnovo.com/` returns 502. The IP
  resolves (`178.62.246.29` on 2026-10-25), so the proxy is up and the backend
  behind it is not. Tracked by the nightly integrity and data-health alert
  issues #1934–#2023, closed with the delisting.
- **Was registered as:** USDC (canonical issuer), corridor `usdc-eur` flagged
  unverified, SEPs 10 and 24, SEP-24 at `https://stellar.bitnovo.com/sep24`.
  `/info` listed deposit and withdraw pairs for EUR, native and USDC with fees
  disabled. The EUR rail asset was never a declared TOML asset.
- **Corridor impact:** none. `usdc-eur` is still served by APS Ramp.
- **Re-list when:** the TOML and `https://stellar.bitnovo.com/sep24/info` both
  answer 200. The corridor was never end-to-end verified, so it comes back
  flagged unverified.

## FinClusive (`finclusive`, `finclusive.com`)

- **Delisted:** 2026-10-25
- **Why:** the TLS certificate on `api.finclusive.com` expired on 2026-10-04.
  That host serves the SEP-6 and SEP-24 transfer server and SEP-10 auth, so any
  client that verifies certificates fails before reaching `/info`. The
  `finclusive.com` TOML is on a different host and still answers 200, which is
  why the hourly ledger, which stops at the TOML, kept reporting the anchor
  healthy. The nightly probe follows the advertised endpoint and failed on it
  every night.
- **Evidence:** `openssl s_client -connect api.finclusive.com:443` reports
  `notAfter=Oct  4 21:47:57 2026 GMT`; `curl` fails with "SSL certificate
  problem: certificate has expired".
- **Was registered as:** USDC (canonical issuer), corridor `usdc-usd` flagged
  unverified (`/info` showed no withdraw types, so the fiat leg was only
  evidenced by the SDF directory), SEPs 6, 10, 24 and 31, transfer server
  `https://api.finclusive.com/stellar/transfer`. Confidence was low.
- **Corridor impact:** `usdc-usd` had no other anchor, so it is now in
  `V11_CORRIDOR_IDS`: resolvable for lookups, hidden from selectors.
- **Re-list when:** `api.finclusive.com` presents a valid certificate and
  `/stellar/transfer/info` answers 200.
- **Open gap:** the hourly ledger probe only reads the TOML, so an expired
  certificate on the transfer server never reaches it. Same blind spot as
  MyKobo. Not fixed here.

## MyKobo (`mykobo`, `mykobo.co`)

- **Delisted:** 2026-09-06
- **Why:** its `stellar.toml` advertises `TRANSFER_SERVER` and
  `TRANSFER_SERVER_SEP0024` on `stellar.mykobo.co`, which has no A or AAAA
  record. Every SEP-6 and SEP-24 call fails to connect, while the TOML itself
  still answers 200.
- **Was registered as:** EURC (issuer
  `GAQRF3UGHBT6JYQZ7YSUYCIYWAF4T2SAA5237Q5LIQYJOHHFAWDXZ7NM`), corridor
  `usdc-eur`, SEPs 6, 24 and 31.
- **Corridor impact:** `usdc-eur` was orphaned until APS Ramp and Bitnovo took
  it over; it is served by APS Ramp now.
- **Re-list when:** MyKobo publishes a transfer server that resolves.
- **Record:** commit `c97c37ce`, and the entry in
  [`SEP_COMPLIANCE.md`](../SEP_COMPLIANCE.md).
