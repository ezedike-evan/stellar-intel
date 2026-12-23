/**
 * OpenAPI Full Orbit snapshot test (#2511).
 *
 * Snapshot the resolved operation (all $ref inlined) for every Full Orbit
 * public v1 route.  Prose (`description` / `summary`) is stripped so that
 * editorial changes do not churn the snapshot; names, types, enums, `required`
 * and parameters are kept.
 *
 * Update with `-u` only when the API change is intended.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const spec = JSON.parse(readFileSync(resolve(process.cwd(), 'public/openapi.json'), 'utf-8')) as {
  paths?: Record<string, Record<string, unknown> | undefined>;
  components?: { schemas?: Record<string, unknown> };
};

// The Full Orbit public routes — any change to parameters or response shape
// must surface as a reviewed diff rather than a silent break.
const ROUTES = [
  ['get', '/api/v1/anchors/census'],
  ['get', '/api/v1/anchors/passing'],
  ['get', '/api/v1/anchors/{id}/price-history'],
  ['get', '/api/v1/corridors/{corridor}/reference'],
  ['get', '/api/v1/anchors/{id}/health'],
  ['get', '/api/v1/anchor-health/ledger'],
  ['get', '/api/publisher/health'],
] as const;

/**
 * Inline every $ref under #/components/schemas/ recursively.  A `seen` set
 * guards against cycles.
 */
function resolveRefs(obj: unknown, seen = new Set<string>()): unknown {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map((it) => resolveRefs(it, seen));
  const record = obj as Record<string, unknown>;
  if ('$ref' in record) {
    const ref = (record as { $ref?: string }).$ref;
    if (typeof ref === 'string' && !seen.has(ref)) {
      seen.add(ref);
      const schemaName = ref.split('/').pop();
      const schema = schemaName ? spec.components?.schemas?.[schemaName] : undefined;
      if (schema === undefined) return record;
      return resolveRefs(schema, seen);
    }
    return record;
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    result[key] = resolveRefs(value, seen);
  }
  return result;
}

/** Strip `description` and `summary` strings so prose edits never churn the snapshot. */
function stripProse(obj: unknown): unknown {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map((it) => stripProse(it));
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (key === 'description' || key === 'summary') {
      result[key] = '';
    } else {
      result[key] = stripProse(value);
    }
  }
  return result;
}

/** Return the operation for a [method, path] pair, or `null` if missing. */
function operation(method: string, path: string): unknown {
  const pathItem = spec.paths?.[path];
  if (!pathItem) return null;
  const op = pathItem[method];
  return op === undefined ? null : op;
}

/** Uppercase the method for clear error messages. */
function methodName([method]: readonly [string, string]): string {
  return method.toUpperCase();
}

describe('OpenAPI Full Orbit routes (#2511)', () => {
  it('asserts every route exists in public/openapi.json', () => {
    for (const route of ROUTES) {
      const op = operation(route[0], route[1]);
      expect(op, `Route ${methodName(route)} ${route[1]} not found in openapi.json`).not.toBeNull();
    }
  });

  for (const route of ROUTES) {
    it(`resolves $ref and strips prose for ${methodName(route)} ${route[1]}`, () => {
      const op = operation(route[0], route[1]);
      // `op` is guaranteed non-null by the preceding `it`; keep the compiler happy.
      if (op === null) return;
      expect(stripProse(resolveRefs(op))).toMatchSnapshot(
        `resolves operation for ${methodName(route)} ${route[1]}`
      );
    });
  }
});
