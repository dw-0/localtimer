/**
 * Jira ticket key validation and normalization (Jira mode, ticket 02).
 *
 * The pattern is case-insensitive and covers multi-word project keys
 * (`META-INFRA-7`) and projects with underscores. The input is trimmed
 * before validation; a valid key is stored and displayed UPPERCASE-normalized
 * (`abc-12` -> `ABC-12`). An empty key is always valid (the field is
 * optional); an invalid key is dropped (null), never blocks the entry.
 */
export const JIRA_KEY_PATTERN = /^[A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)*-[0-9]+$/i;

/**
 * Trims the input; empty -> null (optional field); valid -> UPPERCASE;
 * invalid -> null (the key is discarded, the rest of the entry is saved).
 */
export function normalizeJiraKey(
  raw: string | null | undefined,
): string | null {
  const v = (raw ?? "").trim();
  if (v === "") return null;
  return JIRA_KEY_PATTERN.test(v) ? v.toUpperCase() : null;
}

/** Empty is always valid; otherwise the trimmed input must match the pattern. */
export function isValidJiraKey(raw: string): boolean {
  const v = raw.trim();
  return v === "" || JIRA_KEY_PATTERN.test(v);
}
