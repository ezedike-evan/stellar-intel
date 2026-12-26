import {
  MAINNET_ORACLE_DEPLOYED_AT,
  TESTNET_ORACLE_CONTRACT_ID,
  MAINNET_ORACLE_CONTRACT_ID,
  TESTNET_ORACLE_DEPLOYED_AT,
  recordNetwork,
  resolveOracleContractId,
  type OracleNetwork,
} from '@/lib/oracle/deployment';
import { resolveReadDefaults } from '@/lib/oracle/read';

// Where the on-chain anchor health record lives and how to read it without
// trusting this API (#2474). Pure: it reads the recorded deployment and the
// environment, and makes no network call.

/**
 * The record contract's read-only entry points, in the order an agent is most
 * likely to want them. Exported so a later issue can append `get_status`;
 * tests/oracle-record-info.spec.ts checks every name still exists in
 * contracts/reputation/src/lib.rs, so this cannot drift from the contract.
 */
export const RECORD_READ_FUNCTIONS = [
  { name: 'list_anchors', args: '', returns: 'Vec<String>' },
  {
    name: 'get_probe_signals',
    args: '--anchor_id <anchor id>',
    returns:
      'Option<ProbeSignals>: uptime_bps, p50_latency_ms, p95_latency_ms, drift_flag_count, updated_at, publisher',
  },
  { name: 'get_corridor_rate', args: '--corridor <corridor id>', returns: 'Option<CorridorRate>' },
  { name: 'contract_version', args: '', returns: 'u32' },
] as const;

export interface RecordContractInfo {
  network: OracleNetwork;
  /** The contract holding the record, or null while none is recorded for the network. */
  contractId: string | null;
  /** When the recorded deployment was made; null when unrecorded or when `overridden`. */
  deployedAt: string | null;
  /** True when `ORACLE_CONTRACT_ID` points somewhere other than the recorded deployment. */
  overridden: boolean;
  rpcUrl: string;
  networkPassphrase: string;
  explorerUrl: string | null;
  readFunctions: typeof RECORD_READ_FUNCTIONS;
  verify: { cli: string | null; steps: string[] };
  note: string | null;
}

const recordedContractId = (network: OracleNetwork): string =>
  network === 'mainnet' ? MAINNET_ORACLE_CONTRACT_ID : TESTNET_ORACLE_CONTRACT_ID;

const recordedDeployedAt = (network: OracleNetwork): string =>
  network === 'mainnet' ? MAINNET_ORACLE_DEPLOYED_AT : TESTNET_ORACLE_DEPLOYED_AT;

/**
 * The contract id, network and public RPC for the record, and a command that
 * reads a value from it. The network is the record's, not the site's: a mainnet
 * site reads a testnet record until a mainnet contract is deployed. The RPC is the public default for the network, never
 * `SOROBAN_RPC_URL`: that override may be a private endpoint with a key in it,
 * and this is returned to any caller.
 */
export function getRecordContractInfo(
  network: OracleNetwork = recordNetwork()
): RecordContractInfo {
  let contractId: string | null;
  try {
    contractId = resolveOracleContractId(undefined, network) || null;
  } catch {
    contractId = null;
  }

  const recorded = recordedContractId(network);
  const override = process.env.ORACLE_CONTRACT_ID;
  const overridden = Boolean(override) && override !== recorded;
  const deployedAt = overridden ? null : recordedDeployedAt(network) || null;

  const { rpcUrl, networkPassphrase } = resolveReadDefaults(network);
  const explorerUrl = contractId
    ? `https://stellar.expert/explorer/${network === 'mainnet' ? 'public' : 'testnet'}/contract/${contractId}`
    : null;
  const cli = contractId
    ? `stellar contract invoke --id ${contractId} --rpc-url ${rpcUrl} --network-passphrase "${networkPassphrase}" --source-account <your identity> -- get_probe_signals --anchor_id zeam`
    : null;

  return {
    network,
    contractId,
    deployedAt,
    overridden,
    rpcUrl,
    networkPassphrase,
    explorerUrl,
    readFunctions: RECORD_READ_FUNCTIONS,
    verify: {
      cli,
      steps: [
        'Run the command with your own Stellar identity as the source account; read-only calls are simulated, so nothing is signed or paid.',
        'Compare updated_at (a ledger timestamp in seconds) and uptime_bps in the result with what intel.anchor.health reports for the same anchor.',
        'These are the same values an allowance contract reads from the record, so a match means the contract and this API agree.',
      ],
    },
    note: contractId === null ? `No ${network} deployment is recorded yet.` : null,
  };
}
