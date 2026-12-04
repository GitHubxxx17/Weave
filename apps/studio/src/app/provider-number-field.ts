/** Result of parsing one optional numeric Provider field from its input string. */
export type ParsedNumberField =
  { readonly ok: true; readonly value: number | undefined } | { readonly ok: false };

/**
 * Parses an optional numeric Provider field: an empty string means "unset",
 * otherwise the value must be a finite number in range (temperature 0–2, or a
 * positive integer).
 */
export function parseProviderNumberField(
  raw: string,
  kind: 'temperature' | 'positiveInt',
): ParsedNumberField {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { ok: true, value: undefined };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { ok: false };
  }
  if (kind === 'temperature') {
    return value >= 0 && value <= 2 ? { ok: true, value } : { ok: false };
  }
  return Number.isInteger(value) && value > 0 ? { ok: true, value } : { ok: false };
}
