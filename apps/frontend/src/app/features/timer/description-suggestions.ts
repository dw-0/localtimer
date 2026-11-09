import { TimeEntry } from "../../../data/domain";

export interface Suggestion {
  description: string;
  projectId: number | null;
  tagIds: number[];
  /** The entry's jira key; adopted onto the entry when picked (jira mode on). */
  jiraKey: string | null;
}

/**
 * Description autocomplete: unique (description, project, jira key) triples
 * matching the query, most recent first (entries arrive ordered by started_at
 * DESC), at most 10. The jira key extends the track key (Jira mode, ticket
 * 05): different keys ⇒ separate rows.
 */
export function describeSuggestions(
  query: string,
  entries: TimeEntry[],
): Suggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const e of entries) {
    const d = e.description.trim();
    const dl = d.toLowerCase();
    const key =
      dl + "\u0000" + (e.projectId ?? 0) + "\u0000" + (e.jiraKey ?? "");
    if (!dl || seen.has(key) || !dl.includes(q)) continue;
    seen.add(key);
    out.push({
      description: d,
      projectId: e.projectId,
      tagIds: e.tagIds,
      jiraKey: e.jiraKey,
    });
    if (out.length >= 10) break;
  }
  return out;
}
