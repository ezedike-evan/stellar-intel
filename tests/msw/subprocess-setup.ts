import { setupServer } from 'msw/node';
import { cowrieHandlers } from './handlers';
import { http, HttpResponse, passthrough } from 'msw';
import anchorHealth from '@/constants/anchor-health.json';
import { healthyLedger } from '@/tests/fixtures/healthy-anchor-ledger';

// The server routes through cowrie, so this subprocess must not depend on last
// night's health ledger. The JSON module is shared with the server's own import,
// so overwrite its entries in place before the server loads.
Object.assign(anchorHealth.anchors, healthyLedger(anchorHealth).anchors);

const start = Date.now();
const logReq = (label: string) => console.log(`[${Date.now() - start}ms] MSW: ${label}`);

// 1. MSW intercepts all global fetch/http calls (including axios used by StellarToml)
const server = setupServer(
  ...cowrieHandlers,
  // Catch all TOML requests to prevent long retries
  http.get(/.well-known\/stellar\.toml$/, ({ request }) => {
    logReq(`TOML ${request.url}`);
    if (request.url.includes('cowrie')) {
      return HttpResponse.text(`
TRANSFER_SERVER="https://cowrie.exchange/sep6"
TRANSFER_SERVER_SEP0024="https://cowrie.exchange/sep24"
ANCHOR_QUOTE_SERVER="https://cowrie.exchange/sep38"
      `);
    }
    // For other anchors (e.g. moneygram), return empty to bail out quickly
    return HttpResponse.text('');
  }),
  // Horizon account lookup: prepare builds from the sender's real sequence number.
  http.get(/\/accounts\/G[A-Z0-9]{55}$/, ({ request }) => {
    logReq(`Horizon account ${request.url}`);
    const id = new URL(request.url).pathname.split('/').pop() ?? '';
    return HttpResponse.json({
      id,
      account_id: id,
      sequence: '100',
      subentry_count: 0,
      thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
      flags: {},
      balances: [],
      signers: [],
      data: {},
    });
  }),
  // FX reference rate
  http.get('https://open.er-api.com/v6/latest/USD', () => {
    logReq('FX open.er-api.com');
    return HttpResponse.json({ result: 'success', rates: { NGN: 1600 } });
  }),
  // Cowrie SEP-38 /info
  http.get('https://cowrie.exchange/sep38/info', () => {
    logReq('SEP-38 /info');
    return HttpResponse.json({
      assets: [{ asset: 'stellar:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' }],
    });
  }),
  // Cowrie SEP-38 /prices
  http.get('https://cowrie.exchange/sep38/prices', () => {
    logReq('SEP-38 /prices');
    return HttpResponse.json({
      buy_assets: [
        {
          asset: 'stellar:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
          price: '1600',
        },
      ],
    });
  }),
  // Cowrie SEP-38 /price
  http.get('https://cowrie.exchange/sep38/price', ({ request }) => {
    logReq('SEP-38 /price');
    // A conforming server answers for the amount it was asked about, and prices
    // in sell units per buy unit (SEP-38), at 1600 NGN to the dollar.
    const query = new URL(request.url).searchParams;
    const sellAmount = query.get('sell_amount') ?? '0';
    return HttpResponse.json({
      price: '0.000625',
      total_price: '0.000625',
      sell_amount: sellAmount,
      buy_amount: String(Number(sellAmount) * 1600),
      fee: { total: '0', asset: query.get('sell_asset') },
    });
  }),
  // Catch-all for other cowrie endpoints to prevent real network hangs
  http.get('https://cowrie.exchange/*', ({ request }) => {
    logReq(`Catch-all cowrie ${request.url}`);
    return HttpResponse.json({});
  }),
  // Catch-all to prevent ANY real network requests from hanging the test
  http.all('*', ({ request }) => {
    // Only bypass if it's localhost (e.g. MCP transport) or other necessary
    if (request.url.includes('localhost') || request.url.includes('127.0.0.1')) {
      return passthrough();
    }
    logReq(`Catch-all 404 ${request.url}`);
    return HttpResponse.json({}, { status: 404 });
  })
);

server.listen({ onUnhandledRequest: 'error' });
