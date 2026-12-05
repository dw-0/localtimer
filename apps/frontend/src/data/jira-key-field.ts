import { type Signal, effect, signal } from "@angular/core";
import { isValidJiraKey } from "./jira-key";
import { type JiraKeyValidation, JiraService } from "./jira.service";

/**
 * The Jira key field's validation protocol (ticket 05), owned once instead of
 * per field: the identity cache prefill on open/keep, the "checking" flash on
 * blur, the dedupe that reuses a result for an unchanged key, and the guard
 * that drops a response whose key was replaced mid-flight.
 *
 * Per-instance by design: every field edits a different entry, so the state
 * never leaks between them. The key itself stays with the component (a signal
 * it owns or derives); the field reads it through the passed `Signal` and
 * writes only `validation`.
 */
export class JiraKeyField {
  /** The state to show under the field; `null` = nothing to show. */
  readonly validation = signal<JiraKeyValidation | null>(null);
  /** The key the last blur check ran for, so an unchanged re-blur is free. */
  private lastChecked: string | null = null;
  /** The key the current state belongs to, so an externally replaced key does
   *  not keep showing the previous key's summary. */
  private shownFor: string | null = null;

  constructor(
    private readonly jira: JiraService,
    private readonly key: Signal<string>,
  ) {
    // Prefill: when the field holds a key, show the identity the last blur
    // check captured immediately — the blur check still refreshes it against
    // the instance. Only fills the empty state, never overwrites a live check.
    effect(() => {
      const k = this.key();
      if (k.trim() === "" || !isValidJiraKey(k)) return;
      if (this.shownFor !== null && this.shownFor !== k) {
        this.validation.set(null);
        this.shownFor = null;
      }
      void this.jira
        .cachedIssue(k)
        .then((v) => {
          if (v !== null && this.validation() === null) {
            this.validation.set(v);
            this.shownFor = k;
          }
        })
        .catch(() => undefined);
    });
  }

  /** On blur, resolve the key against the instance: a no-op for an empty key,
   *  and `issueValidation` stays silent when no PAT is connected. Reuses the
   *  last result when the key is unchanged. */
  validate(): void {
    const key = this.key();
    if (key.trim() === "") return;
    if (key === this.lastChecked && this.validation() !== null) return;
    this.lastChecked = key;
    this.validation.set({ state: "checking" });
    void this.jira
      .issueValidation(key)
      .then((v) => {
        // apply only if the key is still the one that was checked
        if (this.key() === key) {
          this.validation.set(v);
          this.shownFor = key;
        }
      })
      .catch(() => this.validation.set(null));
  }

  /** Drop the state entirely: a keystroke makes the shown identity stale,
   *  and so do stop/dialog close. */
  reset(): void {
    this.validation.set(null);
    this.lastChecked = null;
    this.shownFor = null;
  }
}
