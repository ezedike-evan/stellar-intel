/**
 * The faults an anchor check can hit, and one fixed wording for each. Kept free of
 * imports so the pages can use the same words as lib/reputation/diagnosis.ts without
 * pulling the reputation store into the browser bundle.
 */

export type DiagnosisArea = 'site' | 'cashout' | 'price';

export type FaultCode =
  | 'TOML_IS_WEB_PAGE'
  | 'TOML_INVALID'
  | 'CASHOUT_SERVER_MISSING'
  | 'CASHOUT_SERVER_NOT_ACCEPTED'
  | 'CASHOUT_NOT_JSON'
  | 'CASHOUT_DISABLED'
  | 'QUOTE_CONTRADICTS_ITSELF'
  | 'QUOTE_WRONG_AMOUNT'
  | 'QUOTE_OFF_MARKET'
  | 'QUOTE_NOT_OFFERED'
  | 'CERTIFICATE_INVALID'
  | 'DOMAIN_NOT_FOUND'
  | 'ACCESS_REFUSED'
  | 'HTTP_ERROR'
  | 'TIMEOUT'
  | 'NO_CONNECTION'
  | 'UNCLASSIFIED';

export interface Fault {
  title: string;
  meaning: string;
  fix: string;
  /** True when the anchor published it, so where we look from cannot be the cause. */
  published: boolean;
}

export const FAULTS: Record<FaultCode, Fault> = {
  TOML_IS_WEB_PAGE: {
    title: 'The anchor’s settings file has been replaced by a web page',
    meaning:
      'Wallets read stellar.toml to find an anchor’s services. This address returns a normal web page instead, so no wallet can find them, even if they are still running.',
    fix: 'Serve the stellar.toml file at /.well-known/stellar.toml. A website’s catch-all or “not found” page is probably answering that address.',
    published: true,
  },
  TOML_INVALID: {
    title: 'The anchor’s settings file cannot be read',
    meaning: 'stellar.toml has a mistake in it, so wallets cannot find the anchor’s services.',
    fix: 'Check stellar.toml with a TOML validator and correct the line shown in the evidence.',
    published: true,
  },
  CASHOUT_SERVER_MISSING: {
    title: 'No cash-out server is listed',
    meaning: 'The anchor’s stellar.toml does not say where to start a cash-out.',
    fix: 'Add TRANSFER_SERVER_SEP0024 (or TRANSFER_SERVER for SEP-6) to stellar.toml, as an https address.',
    published: true,
  },
  CASHOUT_SERVER_NOT_ACCEPTED: {
    title: 'We do not accept this anchor’s cash-out address yet',
    meaning:
      'The anchor lists a cash-out server on a different domain from its own. For safety we only call domains we have registered, so we cannot test it or cash out through it.',
    fix: '',
    published: false,
  },
  CASHOUT_NOT_JSON: {
    title: 'The cash-out server returns a web page',
    meaning: 'The address listed for cash-outs answers, but not as a cash-out service.',
    fix: 'Make <transfer server>/info return the SEP-24 or SEP-6 JSON. The address in stellar.toml probably points at the website.',
    published: true,
  },
  CASHOUT_DISABLED: {
    title: 'Cash-outs are switched off',
    meaning: 'The anchor’s own service says it is not taking cash-outs for this token.',
    fix: 'If this is not intended, set enabled: true for the asset under withdraw in /info.',
    published: true,
  },
  QUOTE_CONTRADICTS_ITSELF: {
    title: 'The price quote does not add up',
    meaning:
      'The numbers in the anchor’s own quote disagree with each other, so the amount it promises cannot be trusted.',
    fix: 'SEP-38 prices are units sold per unit bought, so sell_amount must equal total_price × buy_amount. The usual cause is multiplying by the price where it should be divided.',
    published: true,
  },
  QUOTE_WRONG_AMOUNT: {
    title: 'The price quote is for a different amount',
    meaning: 'We asked for a price on one amount and the anchor answered for another.',
    fix: 'Return the requested sell_amount in the /price response, and price that amount.',
    published: true,
  },
  QUOTE_OFF_MARKET: {
    title: 'The price is far from the market rate',
    meaning: 'A cash-out at this price would pay noticeably more or less than the market rate.',
    fix: 'Check the rate source behind /price, and that the price is not inverted.',
    published: true,
  },
  QUOTE_NOT_OFFERED: {
    title: 'The anchor does not quote this currency',
    meaning:
      'We list this route, but the anchor says it has no price for it. Either it has stopped serving the currency or our listing is wrong.',
    fix: 'If you do serve this currency, add the pair to your SEP-38 /info and /price.',
    published: false,
  },
  CERTIFICATE_INVALID: {
    title: 'The security certificate is not valid',
    meaning: 'Wallets cannot connect safely to this anchor until its certificate is fixed.',
    fix: 'Renew the TLS certificate for this domain and check that the full chain is served.',
    published: true,
  },
  DOMAIN_NOT_FOUND: {
    title: 'The web address does not exist',
    meaning: 'The anchor’s domain could not be found.',
    fix: 'Check the domain’s DNS records and that its registration has not lapsed.',
    published: false,
  },
  ACCESS_REFUSED: {
    title: 'The server refuses our requests',
    meaning: 'The anchor’s server answers, but turns our check away.',
    fix: 'Allow public requests to stellar.toml and /info. Firewalls and bot protection often block them.',
    published: false,
  },
  HTTP_ERROR: {
    title: 'The server answers with an error',
    meaning: 'The anchor’s server is reachable but not working properly.',
    fix: 'Check the server logs for the status shown in the evidence.',
    published: false,
  },
  TIMEOUT: {
    title: 'The server does not answer in time',
    meaning: 'The anchor’s server took too long to reply.',
    fix: 'Check that the server is up and answers within a few seconds.',
    published: false,
  },
  NO_CONNECTION: {
    title: 'We cannot connect to the server',
    meaning: 'The connection was refused or dropped before the anchor’s server replied.',
    fix: 'Check that the server is running and that a firewall is not dropping connections.',
    published: false,
  },
  UNCLASSIFIED: {
    title: 'The check failed',
    meaning: 'It failed for a reason we have not classified. The evidence shows what we saw.',
    fix: 'See the error in the evidence.',
    published: false,
  },
};

/** Names the fault behind a recorded error. Order matters: most specific first. */
export function faultCode(area: DiagnosisArea, detail: string | null): FaultCode {
  // Addresses are dropped first, so a hostname can never look like an error word.
  const text = (detail ?? '').toLowerCase().replace(/https?:\/\/\S+/g, ' ');

  if (area === 'price') {
    if (text.includes('contradicts itself') || text.includes('quote inverted')) {
      return 'QUOTE_CONTRADICTS_ITSELF';
    }
    if (/quote is for .* when .* requested/.test(text)) return 'QUOTE_WRONG_AMOUNT';
    if (text.includes('bps from market')) return 'QUOTE_OFF_MARKET';
    if (/unsupported asset|unsupported pair/.test(text)) return 'QUOTE_NOT_OFFERED';
  }
  if (area === 'site') {
    if (/is a web page|<!doctype html|<html/.test(text)) return 'TOML_IS_WEB_PAGE';
    if (text.includes('toml is invalid') || text.includes('parsing error')) return 'TOML_INVALID';
  }
  if (area === 'cashout') {
    if (text.includes('not accepted')) return 'CASHOUT_SERVER_NOT_ACCEPTED';
    if (text.includes('not valid json')) return 'CASHOUT_NOT_JSON';
    if (/withdraw is (disabled|absent)/.test(text)) return 'CASHOUT_DISABLED';
  }
  if (text.includes('missing transfer_server')) return 'CASHOUT_SERVER_MISSING';
  if (/enotfound|eai_again/.test(text)) return 'DOMAIN_NOT_FOUND';
  if (/\bcert|unable_to_verify|self.signed/.test(text)) return 'CERTIFICATE_INVALID';
  if (/(http|status code)\s*(401|403|429)\b/.test(text)) return 'ACCESS_REFUSED';
  if (/(http|status code)\s*\d{3}/.test(text)) return 'HTTP_ERROR';
  if (/abort|timed? ?out|timeout/.test(text)) return 'TIMEOUT';
  if (/econnreset|econnrefused|fetch failed|socket/.test(text)) return 'NO_CONNECTION';
  return 'UNCLASSIFIED';
}
