import type { Anchor, Corridor, FeatureGatedAnchorAssetCode, StellarAsset } from '@/types';
import { USDC_ISSUER } from '@/lib/config';
import { flags } from '@/lib/flags';

// ─── USDC asset ───────────────────────────────────────────────────────────────

export const USDC_ASSET: StellarAsset = {
  code: 'USDC',
  issuer: USDC_ISSUER,
  name: 'USD Coin',
};

// USDC remains the default registry asset. USDT entries can be onboarded now,
// but the rate path will ignore them unless this deployment flag is explicitly on.
const enabledFlagValues = new Set(['1', 'on', 'true']);

const ANCHOR_ASSET_FLAGS: Record<FeatureGatedAnchorAssetCode, boolean> = {
  USDT: enabledFlagValues.has((process.env.NEXT_PUBLIC_USDT_ENABLED ?? '').toLowerCase()),
};

/** Returns whether an anchor asset is available to the live rate path. */
export function isAnchorAssetEnabled(assetCode: string): boolean {
  if (assetCode === 'USDT') return ANCHOR_ASSET_FLAGS.USDT;
  return true;
}

// ─── Anchors ──────────────────────────────────────────────────────────────────

export const ANCHORS: Anchor[] = [
  // stellar.moneygram.com: SWITCHED OFF 2026-12-25, every lane. Since 2026-12-02 its
  // /.well-known/stellar.toml answers an HTML page instead of a TOML ("Your wallet app is
  // using an older version of MoneyGram Ramps that is no longer supported. Please contact
  // your wallet provider and ask them to update to the latest version of MoneyGram Ramps."),
  // so there is no SIGNING_KEY, WEB_AUTH_ENDPOINT or TRANSFER_SERVER_SEP0024 to trust and
  // no rate comes back (ledger: ok 2026-12-01, failed every night since 2026-12-03, first with
  // "missing TRANSFER_SERVER_SEP0024"). Health checks are off too (healthChecksOff): the
  // probe cannot succeed against an HTML page. usdc-ngn, usdc-kes, usdc-ghs and usdc-mxn
  // had no other anchor and are in V11_CORRIDOR_IDS below; usdc-brl is still served.
  // Integrating the new MoneyGram Ramps is separate work. Turn back on when the TOML is a
  // TOML again: delete retiredCorridors, retiredNotice, retiredSourceUrl, retiredSourceLabel
  // and healthChecksOff, restore corridors: ['usdc-ngn', 'usdc-kes', 'usdc-ghs', 'usdc-mxn',
  // 'usdc-brl'], and take the four corridors out of V11_CORRIDOR_IDS.
  // See docs/anchors/delisted.md.
  {
    id: 'moneygram',
    name: 'MoneyGram',
    homeDomain: 'stellar.moneygram.com',
    serviceDomain: 'stellar.moneygram.com',
    corridors: [],
    retiredCorridors: ['usdc-ngn', 'usdc-kes', 'usdc-ghs', 'usdc-mxn', 'usdc-brl'],
    retiredNotice:
      'Stellar Intel no longer quotes or routes cash-outs or deposits through MoneyGram. Since 2 December 2026 MoneyGram answers our checks with a page saying this version of MoneyGram Ramps is no longer supported, instead of the details a wallet needs to sign in and start a transfer, so we cannot confirm that a transfer would reach you.',
    retiredSourceUrl:
      'https://github.com/Ezedike-Evan/stellar-intel/blob/main/docs/anchors/delisted.md#moneygram-moneygram-stellarmoneygramcom-corridors-usdc-ngn-usdc-kes-usdc-ghs-usdc-mxn-and-usdc-brl',
    retiredSourceLabel: 'Read what we checked',
    healthChecksOff: true,
    assetCode: 'USDC',
    assetIssuer: USDC_ISSUER,
    seps: ['sep10', 'sep24'],
    sep10ClientDomain: true,
  },
  {
    // Verified 2026-09-23 (census): Cowrie's SEP-6 /info (api.cowrie.exchange/transfer/info)
    // lists deposit [NGNT] and withdraw [NGNT] only; USDC appears solely on its SEP-31 receive
    // rail (api.cowrie.exchange/sep31/direct/info), which we cannot route. So it serves the
    // ngnt-ngn corridor over SEP-6 and tracks usdc-ngn as SEP-31-only.
    id: 'cowrie',
    name: 'Cowrie Exchange',
    homeDomain: 'cowrie.exchange',
    serviceDomain: 'api.cowrie.exchange',
    corridors: ['ngnt-ngn'],
    sep31Corridors: ['usdc-ngn'],
    seps: ['sep6', 'sep10', 'sep31'],
    assetCode: 'NGNT',
    assetIssuer: 'GAWODAROMJ33V5YDFY3NPYTHVYQG7MJXVJ2ND3AOGIHYRWINES6ACCPD',
  },
  // api.anclap.com: WATCH-ONLY (health-only tier). Probed and shown, never quoted or routed.
  // Issuer of ARS and PEN tokens. Its ars-ars and pen-pen lanes were switched off 2026-12-01,
  // when it was registered as anclap.com, whose TLS certificate expired on 2026-11-23 and is
  // still expired. Both issuer accounts name api.anclap.com as their home domain on Horizon,
  // and its SEP-10 challenge is for api.anclap.com, so that is the domain to check.
  // Verified 2026-12-30:
  // stellar.toml answers 200 on a certificate valid to 2027-06-12, ORG_NAME "Grupo Anchor S.A.".
  // TRANSFER_SERVER https://api.anclap.com/transfer6, TRANSFER_SERVER_SEP0024 .../transfer24,
  // WEB_AUTH_ENDPOINT .../auth, KYC_SERVER .../kycserver12. DIRECT_PAYMENT_SERVER is commented
  // out, and there is no SEP-38 key.
  // CURRENCIES: ARS and PEN (issuer GA4TDPNUCZPTOHB3TKUYMDCRVATXKEADH7ZEYEBWJKQKE2UBFCYNBPEN),
  // both fiat and live. No USDC on either rail.
  // SEP-24 /info: 200. Deposit and withdraw on for ARS (min 11, max 500000) and PEN (min 2,
  // max 3000). SEP-10 /auth: answers 200 with a challenge.
  // Route it again only after a real ARS or PEN withdrawal has been seen to arrive: delete
  // watchOnly and the retired* fields, and restore corridors: ['ars-ars', 'pen-pen'].
  // See docs/anchors/delisted.md.
  {
    id: 'anclap',
    name: 'Anclap',
    homeDomain: 'api.anclap.com',
    corridors: [],
    watchOnly: true,
    retiredCorridors: ['ars-ars', 'pen-pen'],
    retiredNotice:
      "Stellar Intel checks Anclap's health but does not quote or route ARS or PEN withdrawals through it. We switched them off when anclap.com's security certificate expired on 23 November 2026. Anclap's service at api.anclap.com answers our checks and lists both withdrawals as available, but we have not yet confirmed that one reaches a bank account.",
    retiredSourceUrl:
      'https://github.com/Ezedike-Evan/stellar-intel/blob/main/docs/anchors/delisted.md#anclap-anclap-apianclapcom-corridors-ars-ars-and-pen-pen',
    retiredSourceLabel: 'Read what we checked',
    assetCode: 'ARS',
    assetIssuer: 'GCYE7C77EB5AWAA25R5XMWNI2EDOKTTFTTPZKM2SR5DI4B4WFD52DARS',
    seps: ['sep6', 'sep10', 'sep24'],
  },
  // ngnc.online: NGN fiat corridor — SEP-24 deposit/withdraw enabled for NGNC token.
  // Verified 2026-09-23. TOML: TRANSFER_SERVER_SEP0024 present.
  // /info: deposit [NGNC] (min 20,000), withdraw [NGNC] (min 10,000).
  // Issuer: GASBV6W7GGED66MXEVC7YZHTWWYMSVYEY35USF2HJZBLABLYIFQGXZY6, anchor_asset NGN.
  // Note: GHSC and KESC are status=pending in TOML and not currently on rail.
  // latamex.com (Settle Network): ARS and BRL fiat corridors — SEP-6 and SEP-24 deposit and withdraw.
  // Verified 2026-09-23. TOML at https://pubnet-sep.latamex.com/.well-known/stellar.toml:
  // TRANSFER_SERVER and TRANSFER_SERVER_SEP0024 = https://transfer-server.zetl.network,
  // WEB_AUTH_ENDPOINT = https://transfer-server.zetl.network/auth. CURRENCIES: ARST issuer
  // GCSAZVWXZKWS4XS223M5F54H2B6XPIIXZZGP7KEAIU6YSL5HDRGCI3DG (anchor_asset ARS), BRLT issuer
  // GCHQ3F2BF5P74DMDNOOGHT5DUCKC773AW5DTOFINC26W4KGYFPYDPRSO (anchor_asset BRL).
  // /info: deposit and withdraw [ARST, BRLT] enabled; plain USDC deposit/withdraw disabled;
  // USDC only via deposit-exchange / withdraw-exchange. No SEP-38.
  // The usdc-ars and usdc-brl corridors are SEP-6 withdraw-exchange (USDC in, ARS/BRL out):
  // rates are indicative (sep6-fee), never a firm SEP-38 quote.
  {
    id: 'latamex',
    name: 'Latamex',
    homeDomain: 'pubnet-sep.latamex.com',
    corridors: ['arst-ars', 'brlt-brl', 'usdc-ars', 'usdc-brl'],
    assetCode: 'ARST',
    assetIssuer: 'GCSAZVWXZKWS4XS223M5F54H2B6XPIIXZZGP7KEAIU6YSL5HDRGCI3DG',
    seps: ['sep6', 'sep10', 'sep24'],
  },
  {
    id: 'ngnc',
    name: 'NGNC',
    homeDomain: 'ngnc.online',
    corridors: ['ngnc-ngn'],
    assetCode: 'NGNC',
    assetIssuer: 'GASBV6W7GGED66MXEVC7YZHTWWYMSVYEY35USF2HJZBLABLYIFQGXZY6',
    seps: ['sep10', 'sep24'],
  },
  // ntokens.com: issuer of a BRL token. The brl-brl lane was SWITCHED OFF 2026-11-30.
  // https://ntokens.com/ says "Critical Information: BRL Discontinued": withdrawal for
  // fiat reais is not ensured after 1 January 2026, and balances are subject to costs,
  // clawbacks and conversion to XLM. Its SEP-24 /info (ntokens-box.bpventures.us) still
  // reported BRL withdraw enabled that day, so an endpoint probe cannot see this: do not
  // re-enable on /info alone. The entry stays so records already made still resolve.
  // See docs/anchors/delisted.md.
  {
    id: 'ntokens',
    name: 'nTokens',
    homeDomain: 'ntokens.com',
    serviceDomain: 'ntokens-box.bpventures.us',
    corridors: [],
    retiredCorridors: ['brl-brl'],
    retiredNotice:
      "Stellar Intel no longer quotes or routes BRL withdrawals through nTokens. nTokens' own site says BRL is discontinued and that withdrawal for fiat reais is not ensured after 1 January 2026.",
    retiredSourceUrl: 'https://ntokens.com/',
    assetCode: 'BRL',
    assetIssuer: 'GDVKY2GU2DRXWTBEYJJWSFXIGBZV6AZNBVVSUHEPZI54LIS6BA7DVVSP',
    seps: ['sep6', 'sep24', 'sep31'],
    // deposit disabled on SEP-6/SEP-24 /info (verified 2026-09-23)
    depositEnabled: false,
  },
  // zeam.money: verified payment rails for BRL and a separate ZAR claim.
  // Verified 2026-09-23. SEP-24 /info at https://anchor.zeam.money/sep24/info
  // lists deposit/withdraw asset pairs [USDC, native]; SEP-31 receive is [USDC].
  // SEP-38 /info at https://anchor.zeam.money/sep38/info advertises assets
  // stellar:USDC:..., stellar:BRL:..., and iso4217:BRL, with country_codes ["BR"].
  // No ZAR asset or country code appears anywhere in the live /info responses.
  // We keep the ZAR route on the registry but flag it as unverified pending an
  // interactive check, rather than silently rewriting the corridor claim.
  {
    id: 'zeam',
    name: 'Zeam Money',
    homeDomain: 'zeam.money',
    corridors: ['usdc-zar', 'usdc-brl'],
    unverifiedCorridors: ['usdc-zar'],
    assetCode: 'USDC',
    assetIssuer: USDC_ISSUER,
    seps: ['sep10', 'sep24', 'sep31', 'sep38'],
  },
  // ramp.aps.money: APS (Advanced Payment Solutions) runs a live SEP-24 USDC ramp,
  // found by the anchor census outside the `anchor` tag. Verified 2026-09-23.
  // TOML: TRANSFER_SERVER_SEP0024 = https://ramp.aps.money/gollum/api/v1/sep0024,
  // WEB_AUTH_ENDPOINT = https://ramp.aps.money/gollum/api/v1/sep0010 (alive, 400).
  // USDC issuer = GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN (canonical).
  // /info: deposit.USDC enabled (min 9.34, max 669.61, 4.5% + 0.25), withdraw.USDC
  // enabled (min 32.33, max 681.81, 1% + 5). No SEP-6, no SEP-38.
  // The SDF directory lists BRL, EUR and CLP payout currencies; /info does not
  // expose them, so all three corridors are registered but flagged unverified:
  // payout currency per corridor unverified (no interactive session run).
  {
    id: 'aps',
    name: 'APS Ramp',
    homeDomain: 'ramp.aps.money',
    corridors: ['usdc-brl', 'usdc-eur', 'usdc-clp'],
    unverifiedCorridors: ['usdc-brl', 'usdc-eur', 'usdc-clp'],
    assetCode: 'USDC',
    assetIssuer: USDC_ISSUER,
    seps: ['sep10', 'sep24'],
  },
  // bitnovo.com: DELISTED 2026-10-25. stellar.bitnovo.com answers every request,
  // the TOML included, with HTTP 502 from its proxy, and has done on each nightly
  // probe for 13 nights running. SEP-24 cannot be reached, so the anchor cannot
  // serve usdc-eur. Nothing here is fixable from our side: re-list when
  // /.well-known/stellar.toml and the advertised SEP-24 /info answer 200 again.
  // Was: USDC (canonical issuer), usdc-eur (unverified), seps sep10/sep24, SEP-24
  // at https://stellar.bitnovo.com/sep24. usdc-eur stays served by APS Ramp.
  // See docs/anchors/delisted.md.
  // perahub.com.ph (PETNET, Philippines): a SEP-31 receiving anchor paying PHP. It was
  // tracked for health and survey coverage and never routed (see the usdc-php corridor entry
  // below for why). SWITCHED OFF 2026-12-01: stellar.perahub.com.ph answers HTTP 403 to every
  // nightly check (degraded 27+ nights in the ledger), so it can no longer be observed. The
  // lane moved from sep31Corridors to retiredCorridors so the registry says so, and health
  // checks are off too (healthChecksOff). Turn back on when its TOML answers 200 again:
  // delete the retired* fields and healthChecksOff, restore sep31Corridors: ['usdc-php'].
  // See docs/anchors/delisted.md. Verified 2026-09-23, as follows.
  //
  // TOML (https://stellar.perahub.com.ph/.well-known/stellar.toml) advertises exactly
  // one transfer server: DIRECT_PAYMENT_SERVER = https://stellar.perahub.com.ph/sep31,
  // alongside WEB_AUTH_ENDPOINT (SEP-10) and a SEP-12 KYC server. No TRANSFER_SERVER
  // (SEP-6) and no TRANSFER_SERVER_SEP0024 (SEP-24) are present, so there is no deposit
  // rail on either side.
  // GET /sep31/info: receive USDC enabled, min 0.1, max 1000, fee 5 + 1%; the transaction
  // field set includes peso_amount. SEP-10 /auth answers (400 without a challenge token);
  // SEP-12 returns 403 to an unauthenticated GET. TOML CURRENCIES lists USDC under the
  // canonical issuer, so the registered assetIssuer is USDC_ISSUER — no look-alike.
  {
    id: 'perahub',
    watchOnly: true,
    name: 'PeraHub',
    homeDomain: 'stellar.perahub.com.ph',
    corridors: [],
    retiredCorridors: ['usdc-php'],
    retiredNotice:
      'Stellar Intel no longer lists PHP payouts through PeraHub. It only offers SEP-31, which Stellar Intel never routes, and stellar.perahub.com.ph has refused every check we run with HTTP 403 for more than 27 nights, so we cannot confirm it is serving.',
    retiredSourceUrl:
      'https://github.com/Ezedike-Evan/stellar-intel/blob/main/docs/anchors/delisted.md#perahub-perahub-stellarperahubcomph-corridor-usdc-php',
    retiredSourceLabel: 'Read what we checked',
    healthChecksOff: true,
    assetCode: 'USDC',
    assetIssuer: USDC_ISSUER,
    seps: ['sep10', 'sep31'],
  },
  // kbtrading.org (KB Trading, BVI) issues CLPX, the Chilean peso token. Verified
  // 2026-09-29 against its own endpoints.
  //
  // The `seps` list here is honest about what the anchor advertises: it really
  // does run SEP-6, SEP-24, SEP-10 and SEP-31, so it is transfer-capable by the
  // mechanical test and isSep31Only() is false for it. Those rails still cannot
  // move the clpx-clp corridor, which is why `corridors` is empty and the lane is
  // recorded in sep31Corridors instead:
  //
  //   GET /sep24/info  deposit.CLPX  enabled, min 14000, max 3500000, no fee
  //                   deposit.BTCLN enabled, min 1000,  max 507059, 1%
  //                   withdraw.CLPX { enabled: false }  <- names it, then refuses it
  //                   withdraw.BTCLN enabled, min 10000, max 507059 (lightning)
  //   GET /sep6/info   the identical shape (withdraw.CLPX disabled; the BTCLN
  //                   withdraw carries a lightning/BOLT11 `type`)
  //   GET /sep31/info  receive.CLPX enabled, min 14000, max 8500000, transfer
  //                   type bank_account
  //
  // So CLPX goes in over SEP-6/SEP-24, but the only way back out to fiat is
  // SEP-31, and SEP-31 is never routed: receiving on it needs a bilateral
  // sending-anchor agreement. A CLPX withdrawal on either programmatic rail is
  // what would make this lane routable, and the anchor currently advertises it as
  // disabled — re-read the withdraw map before treating this lane as anything
  // other than tracked.
  //
  // TOML (https://kbtrading.org/.well-known/stellar.toml, also served for
  // clpx.finance): TRANSFER_SERVER = https://kbtrading.org/sep6,
  // TRANSFER_SERVER_SEP0024 = https://kbtrading.org/sep24, DIRECT_PAYMENT_SERVER =
  // https://kbtrading.org/sep31, WEB_AUTH_ENDPOINT = https://kbtrading.org/auth
  // (responds 400 without a challenge token), KYC_SERVER =
  // https://kbtrading.org/kyc. The Anchor `seps` union has no sep12 member, so
  // SEP-12 is left out rather than misfiled under another protocol.
  // CURRENCIES: CLPX issuer GDYSPBVZHPQTYMGSYNOHRZQNLB3ZWFVQ2F7EP7YBOLRGD42XIC3QUX5G,
  // anchor_asset_type fiat, anchor_asset CLP, status live, display_decimals 2.
  // XCHF, IDRT, TRYB, XSGD and KRW are listed there too, but every one of them
  // is status=test, so they are deliberately not registered here.
  {
    id: 'clpx',
    watchOnly: true,
    name: 'KB Trading (CLPX)',
    homeDomain: 'kbtrading.org',
    corridors: [],
    sep31Corridors: ['clpx-clp'],
    assetCode: 'CLPX',
    assetIssuer: 'GDYSPBVZHPQTYMGSYNOHRZQNLB3ZWFVQ2F7EP7YBOLRGD42XIC3QUX5G',
    seps: ['sep6', 'sep10', 'sep24', 'sep31'],
  },
  // sofizpay.com: DZT (Algerian dinar stablecoin) issuer with live SEP-6 and
  // SEP-24 deposit/withdraw rails — the first Algerian corridor on Stellar.
  // Verified 2026-09-23, re-checked 2026-09-29. Both TRANSFER_SERVER and
  // TRANSFER_SERVER_SEP0024 are "https://sofizpay.com/sep24/" (trailing
  // slash); SEP-24 /info lists deposit/withdraw asset pairs [DZT] with
  // deposit min 500 and withdraw min 1000 at fee 200 + 1%; SEP-10 /auth is
  // alive and a KYC_SERVER is present. The TOML CURRENCIES list only DZT
  // (issuer GCAZI7YBLIDJWIVEL7ETNAZGPP3LC24NO6KAOBWZHUERXQ7M5BC52DLV, no
  // anchor_asset declared), so DZT is registered as the sold asset directly.
  {
    id: 'sofizpay',
    name: 'SofizPay',
    homeDomain: 'sofizpay.com',
    corridors: ['dzt-dzd'],
    assetCode: 'DZT',
    assetIssuer: 'GCAZI7YBLIDJWIVEL7ETNAZGPP3LC24NO6KAOBWZHUERXQ7M5BC52DLV',
    seps: ['sep6', 'sep10', 'sep24'],
  },
  // finclusive.com: DELISTED 2026-10-25. The TLS certificate on
  // api.finclusive.com, which hosts the SEP-6/SEP-24 transfer server and SEP-10
  // auth, expired 2026-10-04, so every client that verifies certificates fails
  // before reaching /info. The home-domain TOML still serves 200, which is why
  // the hourly ledger read this anchor as healthy; the nightly probe follows the
  // advertised endpoint and does not. Nothing here is fixable from our side:
  // re-list when api.finclusive.com presents a valid certificate and /info
  // answers 200. Was: USDC (canonical issuer), usdc-usd (unverified), seps
  // sep6/sep10/sep24/sep31, transfer server
  // https://api.finclusive.com/stellar/transfer. See docs/anchors/delisted.md.
  // mykobo.co: WATCH-ONLY (health-only tier). Probed and shown, never quoted or routed.
  // Verified 2026-12-22:
  // stellar.toml answers 200 (text/plain), ORG_NAME "MYKOBO".
  // TRANSFER_SERVER https://stellar.mykobo.co/sep6, TRANSFER_SERVER_SEP0024 .../sep24,
  // DIRECT_PAYMENT_SERVER .../sep31, WEB_AUTH_ENDPOINT .../auth, KYC_SERVER .../kyc.
  // One currency: EURC (anchor_asset EUR, fiat, live).
  // SEP-6, SEP-24 and SEP-31 /info: host does not resolve, so none connects.
  // SEP-10 /auth: same, no DNS record for stellar.mykobo.co.
  {
    id: 'mykobo',
    name: 'MyKobo',
    homeDomain: 'mykobo.co',
    corridors: [],
    watchOnly: true,
    assetCode: 'EURC',
    assetIssuer: 'GAQRF3UGHBT6JYQZ7YSUYCIYWAF4T2SAA5237Q5LIQYJOHHFAWDXZ7NM',
    seps: ['sep6', 'sep10', 'sep24', 'sep31'],
  },
  // fchain.io: WATCH-ONLY (health-only tier). Probed and shown, never quoted or routed.
  // Verified 2026-12-30:
  // stellar.toml answers 200 (application/toml), ORG_NAME "Muyu Network".
  // TRANSFER_SERVER https://api.fchain.io. No SEP-10, SEP-24, SEP-31 or SEP-38 keys.
  // 9 currencies, no fiat. XRP is crypto (anchor_asset XRP).
  // GET https://api.fchain.io/info: 200. Deposit on for BCH, USDT, WICC, XRP, STM (ETH off);
  // withdraw on for BCH, ETH, USDT, WICC, XRP, STM.
  {
    id: 'fchain',
    name: 'fchain (Muyu Network)',
    homeDomain: 'fchain.io',
    corridors: [],
    watchOnly: true,
    assetCode: 'XRP',
    assetIssuer: 'GBXRPL45NPHCVMFFAYZVUVFFVKSIZ362ZXFP7I2ETNQ3QKZMFLPRDTD5',
    seps: ['sep6'],
  },
  // naobtc.com: WATCH-ONLY (health-only tier). Probed and shown, never quoted or routed.
  // Verified 2026-12-30:
  // stellar.toml answers 200 (application/toml). It has no ORG_NAME.
  // TRANSFER_SERVER https://www.naobtc.com/api. No SEP-10, SEP-24, SEP-31 or SEP-38 keys.
  // Two currencies: BTC (crypto, live) and XEL (dead).
  // GET https://www.naobtc.com/api/info: 200. Deposit and withdraw on for BTC and XEL;
  // BTC withdraw is crypto only, fee 0.0001 + 0.1%, min 0.013.
  {
    id: 'naobtc',
    name: 'NaoBTC',
    homeDomain: 'naobtc.com',
    corridors: [],
    watchOnly: true,
    assetCode: 'BTC',
    assetIssuer: 'GATEMHCCKCY67ZUCKTROYN24ZYT5GK4EQZ65JJLDHKHRUZI3EUEKMTCH',
    seps: ['sep6'],
  },
  // stellarport.io: WATCH-ONLY (health-only tier). Probed and shown, never quoted or routed.
  // Verified 2026-12-30:
  // stellar.toml answers 200 (text/plain), ORG_NAME "Stellarport".
  // TRANSFER_SERVER is on a3s.api.stellarport.io, WEB_AUTH_ENDPOINT is
  // https://api.stellarport.io/Authentication. No SEP-24, SEP-31 or SEP-38 keys.
  // 4 currencies, one issuer, all crypto: BTC, ETH, XRP, LTC.
  // SEP-6 /info: a3s.api.stellarport.io does not resolve, so it cannot be reached.
  // SEP-10: answers 200.
  {
    id: 'stellarport',
    name: 'Stellarport',
    homeDomain: 'stellarport.io',
    corridors: [],
    watchOnly: true,
    assetCode: 'BTC',
    assetIssuer: 'GBVOL67TMUQBGL4TZYNMY3ZQ5WGQYFPFD5VJRWXR72VA33VFNL225PL5',
    seps: ['sep6', 'sep10'],
  },
  // ultracapital.xyz: WATCH-ONLY (health-only tier). Probed and shown, never quoted or routed.
  // Verified 2026-12-30:
  // stellar.toml answers 200 (text/plain), ORG_NAME "Ultra Capital LLC".
  // TRANSFER_SERVER https://ultracapital.xyz/sep6, TRANSFER_SERVER_SEP0024 .../sep24,
  // WEB_AUTH_ENDPOINT .../auth. No SEP-31 or SEP-38 keys.
  // 6 currencies, all crypto and live: yUSDC, yXLM, yETH, yBTC, ETH, BTC.
  // SEP-6 /info: 200. Deposit BTC on, ETH off; withdraw ETH on, BTC off.
  // SEP-24 /info: 200. Deposit on for yBTC, BTC, yXLM, yETH, yUSDC (ETH off); withdraw on
  // for ETH, yETH, yUSDC (yBTC, BTC, yXLM off).
  // SEP-10 /auth: answers 200.
  {
    id: 'ultracapital',
    name: 'Ultra Capital',
    homeDomain: 'ultracapital.xyz',
    corridors: [],
    watchOnly: true,
    assetCode: 'yUSDC',
    assetIssuer: 'GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF',
    seps: ['sep6', 'sep10', 'sep24'],
  },
  // lumenshub.com: WATCH-ONLY (health-only tier). Probed and shown, never quoted or routed.
  // Verified 2026-12-30:
  // stellar.toml answers 200 (text/plain), ORG_NAME "LumensHub".
  // TRANSFER_SERVER https://lumenshub.com/. No SEP-10, SEP-24, SEP-31 or SEP-38 keys.
  // 3 currencies, all crypto and live: POL, XRP, SOL.
  // GET https://lumenshub.com/info: 200. Deposit and withdraw on for all three; withdraw is
  // crypto only, fee 0.1%; XRP min 10.
  {
    id: 'lumenshub',
    name: 'LumensHub',
    homeDomain: 'lumenshub.com',
    corridors: [],
    watchOnly: true,
    assetCode: 'XRP',
    assetIssuer: 'GCVRNJ2WVIU5IZ7IDTN5WUQVAGVDPETTU6QPU7IYUSAL5OFXJ5YEY7X7',
    seps: ['sep6'],
  },
  // mtlf.me: WATCH-ONLY (health-only tier). Probed and shown, never quoted or routed.
  // Verified 2026-12-30:
  // stellar.toml answers 200 (text/plain), ORG_NAME "Montelibero".
  // TRANSFER_SERVER_SEP0024 https://anchor.mtlf.me/sep24, WEB_AUTH_ENDPOINT .../auth.
  // No SEP-6, SEP-31 or SEP-38 keys.
  // 16 currencies. USDM (crypto, anchor_asset USD, live) is the one with a rail; EURMTL is
  // listed as fiat but no rail serves it.
  // SEP-24 /info: 200. Deposit and withdraw on for USDM only, min 1.3, max 300, fee 0.5%
  // with a 0.3 minimum. Both sides settle in USDT (TON or BEP-20), so it is crypto only.
  // SEP-10 /auth: answers 200.
  {
    id: 'montelibero',
    name: 'Montelibero',
    homeDomain: 'mtlf.me',
    corridors: [],
    watchOnly: true,
    assetCode: 'USDM',
    assetIssuer: 'GDHDC4GBNPMENZAOBB4NCQ25TGZPDRK6ZGWUGSI22TVFATOLRPSUUSDM',
    seps: ['sep10', 'sep24'],
  },
  // sl8.online: WATCH-ONLY (health-only tier). Probed and shown, never quoted or routed.
  // Verified 2026-12-30:
  // stellar.toml answers 200 (application/toml), ORG_NAME "Cassator Corp.".
  // TRANSFER_SERVER https://stellar.sl8.online/sep6, TRANSFER_SERVER_SEP0024 .../sep24,
  // WEB_AUTH_ENDPOINT .../auth. No SEP-31 or SEP-38 keys.
  // 51 currencies, all crypto with anchor_asset USDC. SLX is live.
  // SEP-6 and SEP-24 /info: both 200. Deposit and withdraw on for SLX and SSLX, min 0.1,
  // max 1000; withdraw types are bank_account and cash.
  // SEP-10 /auth: answers 200.
  {
    id: 'sl8',
    name: 'Sl8 (Cassator Corp.)',
    homeDomain: 'sl8.online',
    corridors: [],
    watchOnly: true,
    assetCode: 'SLX',
    assetIssuer: 'GBCI6LM7XXEM44OLMEV53WZXKEUQCACURK4NZIHRJN7PAOIYKV7VVXPV',
    seps: ['sep6', 'sep10', 'sep24'],
  },
];

export const KNOWN_ANCHORS = ANCHORS;

// ─── Anchor roles ───────────────────────────────────────────────────────────────

export type AnchorRole = 'routable' | 'watch-only';

/**
 * Routable: serves at least one corridor over SEP-6 or SEP-24, so it can be quoted and routed.
 * Everything else in the registry is probed and recorded, never quoted or routed.
 */
export function anchorRole(anchor: Pick<Anchor, 'corridors' | 'seps'>): AnchorRole {
  const rail = anchor.seps?.some((sep) => sep === 'sep6' || sep === 'sep24') ?? false;
  return anchor.corridors.length > 0 && rail ? 'routable' : 'watch-only';
}

export function roleCounts(anchors: readonly Anchor[] = ANCHORS): {
  watched: number;
  routable: number;
} {
  return {
    watched: anchors.length,
    routable: anchors.filter((a) => anchorRole(a) === 'routable').length,
  };
}

export const ANCHOR_ROLE_DESCRIPTIONS: Record<AnchorRole, string> = {
  routable: 'Quoted and routed for cash-outs, and probed for the health record.',
  'watch-only': 'Probed for the health record. Never quoted or routed.',
};

// ─── Switched-off lanes ───────────────────────────────────────────────────────
//
// Anything that quotes, routes or starts a transfer reads `corridors`, which a
// switched-off lane is not in. The helpers below are for the two other questions.

/** Corridors a record about this anchor may name: those served now and those retired. */
export function recordedCorridorIds(anchor: Anchor): string[] {
  return [...anchor.corridors, ...(anchor.retiredCorridors ?? [])];
}

/** Anchors that served `corridorId` and have it switched off, for saying why it is empty. */
export function anchorsRetiredOn(corridorId: string): Anchor[] {
  return ANCHORS.filter((anchor) => anchor.retiredCorridors?.includes(corridorId));
}

/** True when every lane the anchor had is switched off, so nothing may be started with it. */
export function isWithdrawalRetired(anchor: Anchor): boolean {
  return anchor.corridors.length === 0 && (anchor.retiredCorridors?.length ?? 0) > 0;
}

/** True when each of `anchorIds` has been switched off on `corridorId`. */
export function isCorridorRetiredFor(corridorId: string, anchorIds: readonly string[]): boolean {
  return (
    anchorIds.length > 0 &&
    anchorIds.every((id) =>
      ANCHORS.find((a) => a.id === id)?.retiredCorridors?.includes(corridorId)
    )
  );
}

export const ANCHOR_HOME_DOMAINS: Record<string, string> = Object.fromEntries(
  ANCHORS.map((anchor) => [anchor.id, anchor.homeDomain])
);

// ─── Corridors ────────────────────────────────────────────────────────────────

/** Issuer of the nTokens BRL token sold on the `brl-brl` corridor. */
const BRL_ISSUER = 'GDVKY2GU2DRXWTBEYJJWSFXIGBZV6AZNBVVSUHEPZI54LIS6BA7DVVSP';
/** Issuer of anclap's ARS token (see the anclap anchor entry above). */
const ARS_ISSUER = 'GCYE7C77EB5AWAA25R5XMWNI2EDOKTTFTTPZKM2SR5DI4B4WFD52DARS';
/** Issuer of anclap's PEN token (see the anclap anchor entry above). */
const PEN_ISSUER = 'GA4TDPNUCZPTOHB3TKUYMDCRVATXKEADH7ZEYEBWJKQKE2UBFCYNBPEN';
/** Issuer of NGNC token (see the ngnc anchor entry above). */
const NGNC_ISSUER = 'GASBV6W7GGED66MXEVC7YZHTWWYMSVYEY35USF2HJZBLABLYIFQGXZY6';
/** Issuer of KB Trading's CLPX token (see the clpx anchor entry above). */
const CLPX_ISSUER = 'GDYSPBVZHPQTYMGSYNOHRZQNLB3ZWFVQ2F7EP7YBOLRGD42XIC3QUX5G';
/** Issuer of SofizPay's DZT token (see the sofizpay anchor entry above). */
const DZT_ISSUER = 'GCAZI7YBLIDJWIVEL7ETNAZGPP3LC24NO6KAOBWZHUERXQ7M5BC52DLV';
/** Issuer of Latamex's ARST token (see the latamex anchor entry above). */
const ARST_ISSUER = 'GCSAZVWXZKWS4XS223M5F54H2B6XPIIXZZGP7KEAIU6YSL5HDRGCI3DG';
/** Issuer of Latamex's BRLT token (see the latamex anchor entry above). */
const BRLT_ISSUER = 'GCHQ3F2BF5P74DMDNOOGHT5DUCKC773AW5DTOFINC26W4KGYFPYDPRSO';

/**
 * Corridor ids follow the convention `<on-chain asset code>-<payout fiat code>`,
 * lower-case. Two tokens that share an asset code but have different issuers
 * need different corridor ids.
 */
export const CORRIDORS: Corridor[] = [
  {
    id: 'usdc-ngn',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'NGN',
    countryCode: 'NG',
    countryName: 'Nigeria',
  },
  {
    id: 'ngnt-ngn',
    from: 'NGNT',
    fromIssuer: 'GAWODAROMJ33V5YDFY3NPYTHVYQG7MJXVJ2ND3AOGIHYRWINES6ACCPD',
    fromPeg: 'NGN',
    to: 'NGN',
    countryCode: 'NG',
    countryName: 'Nigeria',
  },
  {
    id: 'usdc-kes',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'KES',
    countryCode: 'KE',
    countryName: 'Kenya',
  },
  {
    id: 'usdc-ghs',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'GHS',
    countryCode: 'GH',
    countryName: 'Ghana',
  },
  {
    id: 'usdc-mxn',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'MXN',
    countryCode: 'MX',
    countryName: 'Mexico',
  },
  {
    id: 'usdc-brl',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'BRL',
    countryCode: 'BR',
    countryName: 'Brazil',
  },
  {
    id: 'usdc-ars',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'ARS',
    countryCode: 'AR',
    countryName: 'Argentina',
  },
  {
    id: 'usdc-pen',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'PEN',
    countryCode: 'PE',
    countryName: 'Peru',
  },
  {
    id: 'usdc-eur',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'EUR',
    countryCode: 'DE',
    countryName: 'Germany',
  },
  {
    id: 'usdc-clp',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'CLP',
    countryCode: 'CL',
    countryName: 'Chile',
  },
  {
    id: 'usdc-usd',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'USD',
    countryCode: 'US',
    countryName: 'United States',
  },
  {
    id: 'brl-brl',
    from: 'BRL',
    fromIssuer: BRL_ISSUER,
    fromPeg: 'BRL',
    to: 'BRL',
    countryCode: 'BR',
    countryName: 'Brazil',
  },
  {
    id: 'ars-ars',
    from: 'ARS',
    fromIssuer: ARS_ISSUER,
    fromPeg: 'ARS',
    to: 'ARS',
    countryCode: 'AR',
    countryName: 'Argentina',
  },
  {
    id: 'pen-pen',
    from: 'PEN',
    fromIssuer: PEN_ISSUER,
    fromPeg: 'PEN',
    to: 'PEN',
    countryCode: 'PE',
    countryName: 'Peru',
  },
  {
    id: 'ngnc-ngn',
    from: 'NGNC',
    fromIssuer: NGNC_ISSUER,
    fromPeg: 'NGN',
    to: 'NGN',
    countryCode: 'NG',
    countryName: 'Nigeria',
  },
  {
    id: 'dzt-dzd',
    from: 'DZT',
    fromIssuer: DZT_ISSUER,
    fromPeg: 'DZD',
    to: 'DZD',
    countryCode: 'DZ',
    countryName: 'Algeria',
  },
  {
    id: 'arst-ars',
    from: 'ARST',
    fromIssuer: ARST_ISSUER,
    fromPeg: 'ARS',
    to: 'ARS',
    countryCode: 'AR',
    countryName: 'Argentina',
  },
  {
    id: 'brlt-brl',
    from: 'BRLT',
    fromIssuer: BRLT_ISSUER,
    fromPeg: 'BRL',
    to: 'BRL',
    countryCode: 'BR',
    countryName: 'Brazil',
  },
  // ─── v1.1 target corridors ────────────────────────────────────────────────
  // Scaffolded ahead of anchor onboarding (see .github/ISSUE_TEMPLATE/anchor-onboard.yml).
  // Gated behind the `v11Corridors` flag AND anchor coverage — see V11_CORRIDOR_IDS
  // and VISIBLE_CORRIDORS below. They remain in CORRIDORS so lookups and validation
  // resolve, but stay out of selectors until an anchor serves them.
  {
    id: 'usdc-zar',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'ZAR',
    countryCode: 'ZA',
    countryName: 'South Africa',
  },
  // XOF is the West African CFA franc, shared across UEMOA states. We anchor the
  // corridor's country metadata to Senegal as the primary onboarding market.
  {
    id: 'usdc-xof',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'XOF',
    countryCode: 'SN',
    countryName: 'Senegal',
  },
  // ─── SEP-31-only corridor ───────────────────────────────────────────────────
  // usdc-php was served by perahub as a SEP-31 receiving anchor and is switched off
  // since 2026-12-01 (see ANCHORS above; it is in perahub's retiredCorridors).
  // It lives in CORRIDORS so the corridor resolves for the record, the onboarding
  // survey and health probes, but it can never be routed: SEP-31 requires a
  // bilateral sending-anchor agreement we do not have, and perahub advertises no
  // SEP-6/SEP-24 rail to quote against. That keeps it out of SERVED_CORRIDOR_IDS
  // (built from `corridors`, never from `sep31Corridors`) and therefore out of
  // VISIBLE_CORRIDORS, so no selector or rate path can pick it up.
  {
    id: 'usdc-php',
    from: 'USDC',
    fromIssuer: USDC_ISSUER,
    fromPeg: 'USD',
    to: 'PHP',
    countryCode: 'PH',
    countryName: 'Philippines',
  },
  // clpx-clp is served by kbtrading only as a SEP-31 receiving anchor (see the
  // clpx entry in ANCHORS above). It lives in CORRIDORS so the lane resolves for
  // the record, the onboarding survey and health probes, but it can never be
  // routed: the anchor's SEP-6/SEP-24 rails take CLPX in but do not pay CLPX out
  // (withdraw.CLPX is advertised disabled), and SEP-31 needs a bilateral
  // sending-anchor agreement. Because the lane is recorded in `sep31Corridors`
  // and not `corridors`, it stays out of SERVED_CORRIDOR_IDS and therefore out of
  // VISIBLE_CORRIDORS, so no selector or rate path can pick it up.
  {
    id: 'clpx-clp',
    from: 'CLPX',
    fromIssuer: CLPX_ISSUER,
    fromPeg: 'CLP',
    to: 'CLP',
    countryCode: 'CL',
    countryName: 'Chile',
  },
];

/**
 * Corridor IDs gated behind the `v11Corridors` feature flag. These are defined
 * in CORRIDORS but excluded from VISIBLE_CORRIDORS until the flag is enabled and
 * at least one anchor serves them.
 */
export const V11_CORRIDOR_IDS: ReadonlySet<string> = new Set([
  'usdc-zar',
  'usdc-xof',
  // usdc-pen: orphaned when anclap was corrected to its own tokens 2026-09-23
  // (usdc-ars is served again by latamex via SEP-6 withdraw-exchange)
  'usdc-pen',
  // usdc-usd: orphaned when finclusive, its only anchor, was delisted 2026-10-25.
  'usdc-usd',
  // brl-brl: switched off 2026-11-30, nTokens says BRL is discontinued (see its entry above).
  'brl-brl',
  // ars-ars and pen-pen: switched off 2026-12-01, anclap's certificate expired (see its entry).
  // Argentina is still served through latamex; Peru has no served corridor.
  'ars-ars',
  'pen-pen',
  // usdc-ngn, usdc-kes, usdc-ghs and usdc-mxn: switched off 2026-12-25, MoneyGram's TOML is an
  // HTML "no longer supported" page (see its entry). No other anchor serves them.
  'usdc-ngn',
  'usdc-kes',
  'usdc-ghs',
  'usdc-mxn',
]);

/**
 * Maintainer-set "typical" USDC amounts per corridor, used to seed the
 * amount input's quick-select chips. Reasonable round numbers per corridor,
 * not derived from real transaction volume.
 */
export const TYPICAL_AMOUNTS: Record<string, number[]> = {
  'usdc-ngn': [50, 100, 200],
  'usdc-kes': [50, 100, 250],
  'usdc-ghs': [50, 100, 200],
  'usdc-mxn': [100, 300, 500],
  'usdc-brl': [100, 250, 500],
  'usdc-ars': [50, 150, 300],
  'usdc-pen': [50, 150, 300],
  'usdc-eur': [100, 300, 500],
  'usdc-clp': [50, 150, 300],
  'usdc-usd': [100, 250, 500],
  'brl-brl': [100, 250, 500],
  'ars-ars': [50000, 100000, 250000],
  'pen-pen': [100, 300, 500],
  'ngnc-ngn': [20000, 50000, 100000],
  'dzt-dzd': [5000, 10000, 25000],
  'arst-ars': [50000, 100000, 250000],
  'brlt-brl': [100, 250, 500],
  'usdc-zar': [50, 150, 300],
  'usdc-xof': [50, 100, 200],
  'ngnt-ngn': [50000, 100000, 200000],
};

/** Corridor IDs that at least one anchor in the registry currently serves. */
export const SERVED_CORRIDOR_IDS: ReadonlySet<string> = new Set(
  ANCHORS.flatMap((anchor) => anchor.corridors)
);

/**
 * Corridors safe to surface in selectors. The set is gated by the registry's
 * served-corridor coverage, and v1.1 target corridors additionally require the
 * feature flag. A corridor can never appear unless an anchor actually serves it.
 */
export const VISIBLE_CORRIDORS: Corridor[] = CORRIDORS.filter((c) => {
  if (!SERVED_CORRIDOR_IDS.has(c.id)) return false;
  if (!V11_CORRIDOR_IDS.has(c.id)) return true;
  return flags.v11Corridors;
});

// ─── Registry stats ─────────────────────────────────────────────────────────────

/** Headline registry counts for the landing stat bar. */
export interface RegistryStats {
  /** Number of integrated anchors. */
  anchors: number;
  /** Distinct corridors actually served by at least one anchor. */
  corridors: number;
  /** Distinct destination countries reachable through those corridors. */
  countries: number;
}

const COUNT_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
] as const;

/**
 * The registry size, spelled out, for prose that names the count. Copy on the
 * home page and in llms.txt used to hard-code "seven" and went stale the moment
 * an anchor was delisted -- on a page whose own comment says it "cannot drift
 * from the registry it describes". Falls back to digits past twelve.
 */
export const ANCHOR_COUNT_WORD: string = COUNT_WORDS[ANCHORS.length] ?? String(ANCHORS.length);

/**
 * Derive headline counts from the registry (#B074). Corridors and countries are
 * counted from the corridors anchors actually serve — not the full corridor
 * table — so the stat bar never advertises a route with no anchor behind it.
 */
export function registryStats(): RegistryStats {
  const servedCorridorIds = new Set(ANCHORS.flatMap((anchor) => anchor.corridors));
  const countryCodes = new Set(
    CORRIDORS.filter((corridor) => servedCorridorIds.has(corridor.id)).map(
      (corridor) => corridor.countryCode
    )
  );
  return {
    anchors: ANCHORS.length,
    corridors: servedCorridorIds.size,
    countries: countryCodes.size,
  };
}
