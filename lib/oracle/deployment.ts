import testnetDeployment from '@/.deployments/testnet.json';
import mainnetDeployment from '@/.deployments/mainnet.json';

// ─── Deployed contract addresses (Issue #723) ─────────────────────────────────
//
// `.deployments/testnet.json` is written by scripts/deploy-oracle-testnet.ts and
// is the record of what is actually deployed. It was, however, only a record:
// the contract address was *also* hardcoded in lib/oracle/read.ts and in
// app/api/publisher/tick/route.ts.
//
// Three copies of an address that changes on every redeploy is a silent
// divergence waiting to happen — and the specific failure is nasty, because the
// publisher would keep writing to one contract while every read returned the
// other one's (empty) state. Nothing would error; the numbers would just be
// wrong.
//
// This module makes the deployment files the single source, so a redeploy that
// updates one updates everything. `.deployments/mainnet.json` has the same shape;
// an empty `contractId` there means "not deployed yet".

interface DeploymentRecord {
  contractId: string;
  network: string;
  deployedAt: string;
}

const testnet = testnetDeployment as DeploymentRecord;
const mainnet = mainnetDeployment as DeploymentRecord;

/** The reputation oracle deployed to testnet. */
export const TESTNET_ORACLE_CONTRACT_ID = testnet.contractId;

/** When that deployment was recorded, for surfacing in demos and diagnostics. */
export const TESTNET_ORACLE_DEPLOYED_AT = testnet.deployedAt;

/**
 * The reputation oracle deployed to mainnet, or an empty string while none has
 * been deployed and recorded in `.deployments/mainnet.json`.
 */
export const MAINNET_ORACLE_CONTRACT_ID = mainnet.contractId;

/** When the mainnet deployment was recorded; empty until there is one. */
export const MAINNET_ORACLE_DEPLOYED_AT = mainnet.deployedAt;

export type OracleNetwork = 'mainnet' | 'testnet';

/**
 * The network the app is configured for: `NEXT_PUBLIC_STELLAR_NETWORK`, with
 * anything other than `mainnet` (including unset and `futurenet`) read as
 * `testnet`, the only other network an oracle is deployed to.
 */
export function currentNetwork(): OracleNetwork {
  return process.env.NEXT_PUBLIC_STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet';
}

/**
 * The oracle address to use, in precedence order:
 *   1. an explicit argument (tests, scripts targeting another deployment)
 *   2. `ORACLE_CONTRACT_ID` (a redeploy that has not been committed yet)
 *   3. the deployment recorded for `network`
 *
 * Throws when the resolved mainnet address is empty: reading or publishing
 * against a mainnet oracle that does not exist yet must fail loudly rather than
 * quietly fall back to the testnet contract.
 */
export function resolveOracleContractId(
  explicit?: string,
  network: OracleNetwork = currentNetwork()
): string {
  const contractId =
    explicit ||
    process.env.ORACLE_CONTRACT_ID ||
    (network === 'mainnet' ? MAINNET_ORACLE_CONTRACT_ID : TESTNET_ORACLE_CONTRACT_ID);

  if (!contractId && network === 'mainnet') {
    throw new Error('No mainnet oracle deployment recorded in .deployments/mainnet.json');
  }
  return contractId;
}

export const ORACLE_RPC_URLS: Record<OracleNetwork, string> = {
  mainnet: 'https://mainnet.sorobanrpc.com',
  testnet: 'https://soroban-testnet.stellar.org',
};

export const ORACLE_PASSPHRASES: Record<OracleNetwork, string> = {
  mainnet: 'Public Global Stellar Network ; September 2015',
  testnet: 'Test SDF Network ; September 2015',
};

export const ORACLE_EXPLORER_BASE: Record<OracleNetwork, string> = {
  mainnet: 'https://stellar.expert/explorer/public',
  testnet: 'https://stellar.expert/explorer/testnet',
};

/**
 * Network the health record contract lives on. Independent of the site's
 * network: testnet until a mainnet record is deployed. `NEXT_PUBLIC_` so client
 * components can link to the right explorer; it is not a secret. The default
 * reads the variable by name so Next.js can inline it in the browser bundle.
 */
export function recordNetwork(
  env: Record<string, string | undefined> = {
    NEXT_PUBLIC_ORACLE_RECORD_NETWORK: process.env.NEXT_PUBLIC_ORACLE_RECORD_NETWORK,
  }
): OracleNetwork {
  return env.NEXT_PUBLIC_ORACLE_RECORD_NETWORK === 'mainnet' ? 'mainnet' : 'testnet';
}

export interface RecordTarget {
  network: OracleNetwork;
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
  explorerBaseUrl: string;
}

/** Everything needed to read the record and link to it, from one network name. */
export function resolveRecordTarget(env?: Record<string, string | undefined>): RecordTarget {
  const network = recordNetwork(env);
  return {
    network,
    contractId: resolveOracleContractId(undefined, network),
    rpcUrl: ORACLE_RPC_URLS[network],
    networkPassphrase: ORACLE_PASSPHRASES[network],
    explorerBaseUrl: ORACLE_EXPLORER_BASE[network],
  };
}

/** Explorer link for a transaction that wrote to the record. */
export function recordExplorerTxUrl(
  txHash: string,
  env?: Record<string, string | undefined>
): string {
  return `${ORACLE_EXPLORER_BASE[recordNetwork(env)]}/tx/${txHash}`;
}
