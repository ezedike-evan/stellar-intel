'use client';
import { useState } from 'react';
import type { Sep6FormField, Sep6FormSchema } from '@/lib/stellar/sep6-form';
import { humanizeKey } from '@/lib/stellar/sep6-form';
import type { KycAnswers } from '@/lib/stellar/sep12';

export interface Sep6KycFormProps {
  schema: Sep6FormSchema;
  onSubmit: (data: KycAnswers) => Promise<void>;
  onCancel: () => void;
  title?: string;
  /** Who is asking, and where the answers go. */
  intro?: string;
  submitLabel?: string;
  /** Answers to start from, when the anchor refused them once. */
  initialValues?: KycAnswers;
  /** Why the anchor refused them. */
  initialError?: string;
}

/**
 * The details an anchor asks for. The answers live in this component only: they are
 * handed to `onSubmit` and are gone when it unmounts.
 */
export function Sep6KycForm({
  schema,
  onSubmit,
  onCancel,
  title,
  intro,
  submitLabel = 'Submit',
  initialValues,
  initialError,
}: Sep6KycFormProps) {
  const [values, setValues] = useState<KycAnswers>(() =>
    Object.fromEntries(schema.fields.map((f) => [f.key, initialValues?.[f.key] ?? '']))
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(initialError ?? null);

  const required = schema.fields.filter((f) => f.required);
  const optional = schema.fields.filter((f) => !f.required);
  // A form with nothing required would otherwise open as an empty box.
  const foldOptional = required.length > 0 && optional.length > 3;

  function validate(): boolean {
    const result = schema.schema.safeParse(values);
    if (result.success) {
      setErrors({});
      return true;
    }
    const fieldErrors: Record<string, string> = {};
    for (const issue of result.error.issues) {
      const key = issue.path[0];
      if (typeof key === 'string' && !fieldErrors[key]) {
        fieldErrors[key] = issue.message;
      }
    }
    setErrors(fieldErrors);
    return false;
  }

  function handleChange(key: string, value: string | File) {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!validate()) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onSubmit(values);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setSubmitting(false);
    }
  }

  const hasErrors = Object.keys(errors).length > 0;
  const renderField = (field: Sep6FormField) => (
    <KycField
      key={field.key}
      field={field}
      value={values[field.key] ?? ''}
      error={errors[field.key]}
      onChange={(value) => handleChange(field.key, value)}
    />
  );

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
      {title && <h3 className="text-primary-text text-base font-semibold text-balance">{title}</h3>}
      {intro && <p className="text-secondary-text -mt-2 text-sm text-pretty">{intro}</p>}

      {required.map(renderField)}
      {foldOptional ? (
        <details className="border-border rounded-lg border px-3 py-2">
          <summary className="text-secondary-text cursor-pointer text-sm font-medium">
            Optional details ({optional.length})
          </summary>
          <div className="mt-3 flex flex-col gap-4 pb-1">{optional.map(renderField)}</div>
        </details>
      ) : (
        optional.map(renderField)
      )}

      {submitError && (
        <p role="alert" className="text-status-down text-sm">
          {submitError}
        </p>
      )}

      <div className="flex gap-3 pt-2">
        <button
          type="submit"
          disabled={submitting || hasErrors}
          className="bg-accent text-background focus:ring-accent flex-1 rounded-lg px-4 py-2 text-sm font-medium transition-colors hover:opacity-90 focus:ring-2 focus:ring-offset-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? 'Submitting…' : submitLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={submitting}
          className="border-control-border text-secondary-text hover:bg-bg-sunken focus:ring-control-border flex-1 rounded-lg border px-4 py-2 text-sm font-medium transition-colors focus:ring-2 focus:ring-offset-2 focus:outline-none disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Anchor values such as `bank_account` read as words; codes and names are left as they are. */
const choiceLabel = (choice: string) =>
  /^[a-z][a-z_]{2,}$/.test(choice) ? humanizeKey(choice) : choice;

function KycField({
  field,
  value,
  error,
  onChange,
}: {
  field: Sep6FormField;
  value: string | File;
  error: string | undefined;
  onChange: (value: string | File) => void;
}) {
  const fieldId = `sep6-kyc-${field.key}`;
  const errorId = `${fieldId}-error`;
  const hintId = `${fieldId}-hint`;
  const describedBy = [field.hint ? hintId : '', error ? errorId : ''].filter(Boolean).join(' ');

  const shared = {
    id: fieldId,
    'aria-required': field.required,
    'aria-describedby': describedBy || undefined,
    'aria-invalid': !!error,
    className: `bg-bg-base text-primary-text rounded-md border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent ${
      error ? 'border-status-down/40 focus:ring-status-down' : 'border-control-border'
    }`,
  };

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={fieldId} className="text-secondary-text text-sm font-medium">
        {field.label}
        {field.required && (
          <span className="text-status-down ml-1" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {field.hint && (
        <p id={hintId} className="text-secondary-text text-xs">
          {field.hint}
        </p>
      )}

      {field.type === 'select' && field.choices ? (
        <select
          {...shared}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Select…</option>
          {field.choices.map((choice) => (
            <option key={choice} value={choice}>
              {choiceLabel(choice)}
            </option>
          ))}
        </select>
      ) : field.type === 'file' ? (
        <input
          {...shared}
          type="file"
          accept="image/*,application/pdf"
          onChange={(e) => onChange(e.target.files?.[0] ?? '')}
        />
      ) : (
        <input
          {...shared}
          type={field.type === 'select' ? 'text' : field.type}
          autoComplete={field.autoComplete ?? 'off'}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      )}

      {error && (
        <p id={errorId} role="alert" className="text-status-down text-xs">
          {error}
        </p>
      )}
    </div>
  );
}
