import { parseSepErrorBody } from './errors';
import type { CustomerStatus, Sep12CustomerField, Sep12CustomerResponse } from '@/types';

/** What the user gave for each field. A file is an image or a document of theirs. */
export type KycAnswers = Record<string, string | File>;

export type KycFieldType = 'string' | 'binary' | 'date';

export interface KycFieldDescriptor {
  key: string;
  type: KycFieldType;
  required: boolean;
  description?: string;
}

function normalizeCustomerStatus(raw: unknown): CustomerStatus {
  if (raw === 'ACCEPTED' || raw === 'NEEDS_INFO' || raw === 'PROCESSING' || raw === 'REJECTED') {
    return raw;
  }
  return 'NEEDS_INFO';
}

function parseCustomerBody(data: Record<string, unknown>): Sep12CustomerResponse {
  return {
    ...(typeof data['id'] === 'string' ? { id: data['id'] } : {}),
    status: normalizeCustomerStatus(data['status']),
    ...(data['fields'] != null
      ? { fields: data['fields'] as Record<string, Sep12CustomerField> }
      : {}),
    ...(data['provided_fields'] != null
      ? { provided_fields: data['provided_fields'] as Record<string, Sep12CustomerField> }
      : {}),
    ...(typeof data['message'] === 'string' ? { message: data['message'] } : {}),
  };
}

/** Sends details to the anchor: as JSON, or as a form when there is a file among them. */
export async function putCustomer(
  kycServer: string,
  jwt: string,
  fields: KycAnswers
): Promise<Sep12CustomerResponse> {
  const answered = Object.entries(fields).filter(([, value]) => value !== '');
  const hasFile = answered.some(([, value]) => typeof value !== 'string');
  let body: BodyInit = JSON.stringify(Object.fromEntries(answered));
  if (hasFile) {
    const form = new FormData();
    // SEP-12 wants files last, so the anchor knows whose they are when it reads them.
    const filesLast = answered.sort(
      ([, a], [, b]) => Number(typeof a !== 'string') - Number(typeof b !== 'string')
    );
    for (const [key, value] of filesLast) form.append(key, value);
    body = form;
  }

  const res = await fetch(`${kycServer}/customer`, {
    method: 'PUT',
    headers: {
      // The browser sets the form's own content type, with its boundary.
      ...(hasFile ? {} : { 'Content-Type': 'application/json' }),
      Authorization: `Bearer ${jwt}`,
    },
    body,
  });

  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    throw parseSepErrorBody(body, res.status);
  }

  const data = (await res.json()) as Record<string, unknown>;
  return parseCustomerBody(data);
}

export async function getCustomer(
  kycServer: string,
  jwt: string,
  query?: string | { id?: string; transaction_id?: string; signal?: AbortSignal }
): Promise<Sep12CustomerResponse> {
  const { signal, ...params } = typeof query === 'string' ? { id: query } : (query ?? {});
  const url = new URL(`${kycServer}/customer`);
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
  }

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${jwt}` },
    ...(signal ? { signal } : {}),
  });

  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    throw parseSepErrorBody(body, res.status);
  }

  const data = (await res.json()) as Record<string, unknown>;
  return parseCustomerBody(data);
}

interface CustomerField {
  type?: string;
  description?: string;
  optional?: boolean;
}

function toKycFieldType(raw: unknown): KycFieldType {
  if (raw === 'binary' || raw === 'date') return raw;
  return 'string';
}

export function resolveKycFields(
  withdrawResponse: Record<string, unknown>,
  customerResponse: Record<string, unknown>
): KycFieldDescriptor[] {
  const map = new Map<string, KycFieldDescriptor>();

  const withdrawFields = withdrawResponse['fields'];
  if (Array.isArray(withdrawFields)) {
    for (const key of withdrawFields) {
      if (typeof key === 'string') {
        map.set(key, { key, type: 'string', required: true });
      }
    }
  }

  const customerFields = customerResponse['fields'];
  if (
    customerFields !== null &&
    typeof customerFields === 'object' &&
    !Array.isArray(customerFields)
  ) {
    for (const [key, raw] of Object.entries(customerFields as Record<string, unknown>)) {
      const field = raw as CustomerField;
      map.set(key, {
        key,
        type: toKycFieldType(field?.type),
        required: field?.optional !== true,
        ...(field?.description !== undefined ? { description: field.description } : {}),
      });
    }
  }

  const descriptors = Array.from(map.values());
  return descriptors.sort((a, b) => {
    if (a.required === b.required) return 0;
    return a.required ? -1 : 1;
  });
}
