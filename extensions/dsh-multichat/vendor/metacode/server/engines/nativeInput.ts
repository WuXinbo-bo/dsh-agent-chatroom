/** Submission, idempotency and dispatch evidence must hash the same text.
 * Do not normalize stored history or relax receipt identity comparisons. */
export function nativeInputText(value: unknown): string {
  return String(value || '').trim();
}
