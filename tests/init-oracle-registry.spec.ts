/**
 * @vitest-environment node
 *
 * The seeding script has to use the contract's own argument names: it once sent
 * `admin` for `caller`, and no anchor could be registered.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { seedRegistry, type RegistryClient } from '../scripts/init-oracle-registry';

function fakeClient(anchors: string[] = [], corridors: string[] = []) {
  const write = vi.fn(async (_args: Record<string, string>) => ({ signAndSend: vi.fn() }));
  const client = {
    list_anchors: async () => ({ result: anchors }),
    list_corridors: async () => ({ result: corridors }),
    register_anchor: write,
    register_corridor: write,
  } as unknown as RegistryClient;
  return { client, write };
}

/** Argument names of a contract function, without the leading `env`. */
function contractArgs(name: string): string[] {
  const source = readFileSync('contracts/reputation/src/lib.rs', 'utf8');
  const params = new RegExp(`pub fn ${name}\\(([^)]*)\\)`).exec(source)?.[1] ?? '';
  return [...params.matchAll(/(\w+):/g)].map((m) => m[1]!).filter((arg) => arg !== 'env');
}

describe('seedRegistry', () => {
  it('sends the argument names the contract declares', async () => {
    const { client, write } = fakeClient();
    expect(await seedRegistry(client, 'GADMIN', ['a1'], ['usdc-usd'], () => {})).toBe(0);
    expect(Object.keys(write.mock.calls[0]![0])).toEqual(contractArgs('register_anchor'));
    expect(Object.keys(write.mock.calls[1]![0])).toEqual(contractArgs('register_corridor'));
  });

  it('adds only what the contract does not list', async () => {
    const { client, write } = fakeClient(['a1'], ['usdc-usd']);
    await seedRegistry(client, 'GADMIN', ['a1', 'a2'], ['usdc-usd'], () => {});
    expect(write.mock.calls).toEqual([[{ caller: 'GADMIN', anchor_id: 'a2' }]]);
  });

  it('carries on after a failure and reports how many', async () => {
    const { client, write } = fakeClient();
    write.mockRejectedValueOnce(new Error('timeout'));
    expect(await seedRegistry(client, 'GADMIN', ['a1', 'a2'], [], () => {})).toBe(1);
    expect(write).toHaveBeenCalledTimes(2);
  });
});
