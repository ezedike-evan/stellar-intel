import { z } from 'zod';

export type Sep6FieldType = 'text' | 'select' | 'date' | 'file' | 'email' | 'tel';

export interface Sep6FormField {
  key: string;
  label: string;
  type: Sep6FieldType;
  required: boolean;
  choices?: string[];
  /** What the anchor says about the field, when it adds something to the label. */
  hint?: string;
  /** The HTML autocomplete token, so the browser can fill in what it already knows. */
  autoComplete?: string;
}

export interface Sep6FormSchema {
  fields: Sep6FormField[];
  schema: z.ZodObject<Record<string, z.ZodTypeAny>>;
}

type RawField = { description: string; choices?: string[]; optional?: boolean };

/** A field as an anchor describes it: SEP-12 `fields`, or SEP-6 `/info` `fields`. */
export interface RawKycField {
  label?: string;
  type?: string;
  description?: string;
  choices?: string[];
  optional?: boolean;
}

function textValidator(label: string, required: boolean): z.ZodTypeAny {
  const stringSchema = z.string().min(1, `${label} is required`);
  return required ? stringSchema : z.string().optional();
}

function buildFieldValidator(field: RawField): z.ZodTypeAny {
  const required = field.optional !== true;
  const { choices } = field;

  if (choices && choices.length > 0) {
    const enumSchema = z.enum(choices as [string, ...string[]]);
    return required ? enumSchema : enumSchema.optional();
  }
  return textValidator(field.description, required);
}

export function buildSep6FormSchema(fields: Record<string, RawField>): Sep6FormSchema {
  const formFields: Sep6FormField[] = [];
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, raw] of Object.entries(fields)) {
    formFields.push({
      key,
      label: raw.description,
      type: raw.choices && raw.choices.length > 0 ? 'select' : 'text',
      required: raw.optional !== true,
      ...(raw.choices ? { choices: raw.choices } : {}),
    });
    shape[key] = buildFieldValidator(raw);
  }

  return {
    fields: formFields,
    schema: z.object(shape),
  };
}

// ─── Forms built from what an anchor asks for ─────────────────────────────────

/** SEP-9 keys the browser may already know the answer to. */
const AUTOCOMPLETE: Readonly<Record<string, string>> = {
  first_name: 'given-name',
  last_name: 'family-name',
  additional_name: 'additional-name',
  email_address: 'email',
  mobile_number: 'tel',
  birth_date: 'bday',
  address: 'street-address',
  city: 'address-level2',
  state_or_province: 'address-level1',
  postal_code: 'postal-code',
};

/** `bank_account_number` → "Bank account number". */
export function humanizeKey(key: string): string {
  const words = key
    .replace(/[._-]+/g, ' ')
    .trim()
    .replace(/\b(id|ip|cbu|clabe|iban|swift|sepa)\b/gi, (word) => word.toUpperCase());
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function fieldType(key: string, raw: RawKycField): Sep6FieldType {
  if (raw.choices && raw.choices.length > 0) return 'select';
  if (raw.type === 'binary') return 'file';
  if (raw.type === 'date' || key.endsWith('_date')) return 'date';
  if (key === 'email_address') return 'email';
  if (key === 'mobile_number') return 'tel';
  return 'text';
}

/** Drops descriptions that only repeat the label ("The customer's first name"). */
function fieldHint(label: string, description: string | undefined): string | undefined {
  if (!description) return undefined;
  const plain = description.replace(/^the\s+/i, '').replace(/^customer['’]s\s+/i, '');
  return plain.toLowerCase().replace(/\.$/, '') === label.toLowerCase() ? undefined : description;
}

function kycValidator(field: Sep6FormField): z.ZodTypeAny {
  const { label, required, type, choices } = field;
  const blank = z.literal('').optional();
  if (type === 'file') {
    const file = z.instanceof(File, { message: `${label} is required` });
    return required ? file : z.union([file, blank]);
  }
  if (type === 'select' && choices) {
    const choice = z.enum(choices as [string, ...string[]], { message: `Choose an answer` });
    return required ? choice : z.union([choice, blank]);
  }
  return textValidator(label, required);
}

/** The form for a set of anchor fields, what it must have first. */
export function buildKycForm(raw: Record<string, RawKycField>): Sep6FormSchema {
  const fields = Object.entries(raw)
    .map(([key, field]): Sep6FormField => {
      const label = field.label ?? humanizeKey(key);
      const hint = fieldHint(label, field.description);
      const autoComplete = AUTOCOMPLETE[key];
      return {
        key,
        label,
        type: fieldType(key, field),
        required: field.optional !== true,
        ...(field.choices && field.choices.length > 0 ? { choices: field.choices } : {}),
        ...(hint ? { hint } : {}),
        ...(autoComplete ? { autoComplete } : {}),
      };
    })
    .sort((a, b) => Number(b.required) - Number(a.required));

  return {
    fields,
    schema: z.object(Object.fromEntries(fields.map((f) => [f.key, kycValidator(f)]))),
  };
}
