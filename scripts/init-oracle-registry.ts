/**
 * Seed the on-chain reputation oracle registry with the anchors and corridors
 * defined in constants/anchors.ts. The contract refuses a record for any it does
 * not list. Only what is missing is added, so it is safe to run again.
 *
 * Required env vars:
 *   ORACLE_CONTRACT_ID           — deployed Soroban reputation contract address (C…)
 *   ADMIN_SECRET_KEY             — admin keypair secret (S…)
 *
 * Optional env vars (defaults shown):
 *   NEXT_PUBLIC_STELLAR_NETWORK  — "mainnet" | "testnet"  (default: testnet)
 *   ORACLE_RPC_URL               — Soroban RPC endpoint
 *                                  (default: https://soroban-testnet.stellar.org)
 *
 * Usage:
 *   tsx --tsconfig tsconfig.scripts.json scripts/init-oracle-registry.ts
 */

import { contract, Keypair, Networks } from '@stellar/stellar-sdk';
import { ANCHORS, CORRIDORS } from '../constants/anchors';
import { TESTNET_ANCHORS } from '../constants/testnet-anchors';

// ─── Types ────────────────────────────────────────────────────────────────────

type Write = Promise<{ signAndSend(): Promise<unknown> }>;

/** Argument names are the contract's own: the client encodes them by name. */
export interface RegistryClient {
  list_anchors(): Promise<{ result: string[] }>;
  list_corridors(): Promise<{ result: string[] }>;
  register_anchor(args: { caller: string; anchor_id: string }): Write;
  register_corridor(args: { caller: string; corridor: string }): Write;
}

// ─── Seeding ──────────────────────────────────────────────────────────────────

/** Registers whatever the contract does not list yet. Returns how many failed. */
export async function seedRegistry(
  client: RegistryClient,
  caller: string,
  anchorIds: readonly string[],
  corridorIds: readonly string[],
  log: (line: string) => void = console.log
): Promise<number> {
  let failed = 0;
  const add = async (label: string, listed: boolean, write: () => Write) => {
    if (listed) return log(`  ${label} already registered`);
    try {
      await (await write()).signAndSend();
      log(`  ${label} ✓`);
    } catch (err: unknown) {
      failed += 1;
      log(`  ${label} FAILED: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const anchors = new Set((await client.list_anchors()).result);
  for (const anchor_id of anchorIds) {
    await add(`anchor ${anchor_id}`, anchors.has(anchor_id), () =>
      client.register_anchor({ caller, anchor_id })
    );
  }
  const corridors = new Set((await client.list_corridors()).result);
  for (const corridor of corridorIds) {
    await add(`corridor ${corridor}`, corridors.has(corridor), () =>
      client.register_corridor({ caller, corridor })
    );
  }
  return failed;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const CONTRACT_ID = process.env['ORACLE_CONTRACT_ID'];
  const ADMIN_SECRET = process.env['ADMIN_SECRET_KEY'];
  const NETWORK = process.env['NEXT_PUBLIC_STELLAR_NETWORK'] ?? 'testnet';
  const RPC_URL =
    process.env['ORACLE_RPC_URL'] ??
    (NETWORK === 'mainnet'
      ? 'https://mainnet.sorobanrpc.com'
      : 'https://soroban-testnet.stellar.org');
  const NETWORK_PASSPHRASE = NETWORK === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

  if (!CONTRACT_ID) throw new Error('ORACLE_CONTRACT_ID is required');
  if (!ADMIN_SECRET) throw new Error('ADMIN_SECRET_KEY is required');

  const adminKeypair = Keypair.fromSecret(ADMIN_SECRET);
  const { signTransaction } = contract.basicNodeSigner(adminKeypair, NETWORK_PASSPHRASE);

  // Build a contract client — reads the contract interface from the network at
  // runtime so method args are mapped automatically.
  const client = (await contract.Client.from({
    contractId: CONTRACT_ID,
    rpcUrl: RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
    publicKey: adminKeypair.publicKey(),
    signTransaction,
  })) as unknown as RegistryClient;

  const anchors = NETWORK === 'mainnet' ? ANCHORS : [...ANCHORS, ...TESTNET_ANCHORS];
  console.log(`Network:  ${NETWORK}`);
  console.log(`Contract: ${CONTRACT_ID}`);
  console.log(`Admin:    ${adminKeypair.publicKey()}`);
  console.log(`List:     ${NETWORK === 'mainnet' ? 'mainnet' : 'mainnet and testnet'} anchors\n`);

  const failed = await seedRegistry(
    client,
    adminKeypair.publicKey(),
    anchors.map((a) => a.id),
    CORRIDORS.map((c) => c.id)
  );
  if (failed > 0) {
    console.error(`\n${failed} not registered. Run this again to add them.`);
    process.exitCode = 1;
    return;
  }
  console.log('\nRegistry seeded.');
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/init-oracle-registry.ts')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
