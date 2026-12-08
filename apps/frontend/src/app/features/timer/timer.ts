import {
  computed,
  inject,
  Injectable,
  InjectionToken,
  signal,
} from "@angular/core";
import { EntriesService } from "../../../data/entries.service";
import { normalizeJiraKey } from "../../../data/jira-key";
import { RunningEntry, SessionService } from "../../../data/session.service";
import { TimeStore } from "../../../data/time-store";
import { toLocalIso } from "../../core/time";
import {
  applyRulesOnTimerStart,
  JiraRuleApplyService,
  type RunRuleResult,
} from "../../shared/jira-rule-apply";

/** Injectable clock; specs replace it with a controllable now(). */
export const TIMER_CLOCK = new InjectionToken<() => number>("TIMER_CLOCK", {
  providedIn: "root",
  factory: () => Date.now,
});

/** "What the next entry will be" while idle; promoted by start(). */
interface Draft {
  description: string;
  tagIds: number[];
  projectId: number | null;
  /** The pending Jira key (Jira mode): shown in the idle key field and
   *  promoted onto the run by start(). Cleared on stop — the key already
   *  lands on the stopped entry, so the field starts fresh for the next run. */
  jiraKey: string;
}

const emptyDraft = (): Draft => ({
  description: "",
  tagIds: [],
  projectId: null,
  jiraKey: "",
});

/** One run, one token: the entry stop() writes carries it as idempotency key. */
const newRunToken = (): string => crypto.randomUUID();

/** How long stop() waits for an in-flight rule apply before writing the entry
 *  without its result — bounded so a hung Jira call cannot block the ledger
 *  write (and a restart via start()-while-running) indefinitely. */
const RULE_APPLY_SETTLE_MS = 5_000;

/**
 * The timer machine: the running entry and the idle draft ("what the next
 * entry will be"). start() with no args promotes the draft; the universal
 * setDescription/setTags/setProject edit the running entry while running and
 * the draft when idle.
 * Owns its 500 ms tick interval, so any start path (header, entry-row play
 * button) gets a live display; tick() is a no-op while idle.
 *
 * Persistence: the running entry is written to the running_session table on
 * every mutation, so a webview destruction (window close) or app restart
 * restores it — elapsed is timestamp-derived, so it stays correct across that.
 */
@Injectable({ providedIn: "root" })
export class Timer {
  private readonly entries = inject(EntriesService);
  private readonly store = inject(TimeStore);
  private readonly session = inject(SessionService);
  private readonly now = inject(TIMER_CLOCK);
  private readonly ruleApply = inject(JiraRuleApplyService);
  private clock: ReturnType<typeof setInterval> | null = null;

  /**
   * The in-flight start (idle → session row saved → live), or null. An
   * overlapping start supersedes it: the superseded work saves its row but
   * must not go live, so the last call wins.
   */
  private pendingStart: Promise<void> | null = null;

  /**
   * Monotonic start counter: the identity an in-flight start checks against,
   * since an async IIFE cannot reference its own `const` in the initializer.
   * An overlapping start bumps it, superseding the in-flight one.
   */
  private startGeneration = 0;

  /**
   * The most recent run's rule apply and its result. stop() awaits the former
   * before writing the ledger entry — a quick stop must not silently drop the
   * result — and merges the latter into the entry write, keyed by the run
   * token, even when the promotion onto `running` was skipped.
   */
  private ruleApplyWork: Promise<void> | null = null;
  private ruleResult: { token: string; result: RunRuleResult } | null = null;
  /** The key identity the run's rules last applied for: a mid-run key edit to
   *  the same (normalized) identity does not re-fire the apply. */
  private ruleAppliedKey: { token: string; key: string } | null = null;
  /** The latest session save, so stop() can order the clear after it. */
  private persistWork: Promise<void> | null = null;

  readonly running = signal<RunningEntry | null>(null);
  /** ms since start; 0 when idle */
  readonly elapsed = signal(0);
  private readonly draft = signal(emptyDraft());

  /** What the input shows: the running entry while running, the draft when idle. */
  readonly description = computed(() => {
    const r = this.running();
    return r ? r.description : this.draft().description;
  });
  readonly tagIds = computed(() => {
    const r = this.running();
    return r ? r.tagIds : this.draft().tagIds;
  });
  readonly projectId = computed(() => {
    const r = this.running();
    return r ? r.projectId : this.draft().projectId;
  });
  /** The key field's value: the running entry's key while running, the
   *  idle draft's pending key when idle. */
  readonly jiraKey = computed(() => {
    const r = this.running();
    return r ? r.jiraKey : this.draft().jiraKey;
  });

  /**
   * Starts a new tracking run; with no args it promotes the draft. The
   * session row is saved before the run goes live — the row is the durable
   * source of truth, so a crash mid-run is never a lost session. Overlapping
   * starts coalesce: the last call wins. While a run is already live (e.g.
   * the play button on a history row), it stops that run first — the old
   * entry is persisted — then begins the new one, so a row's play button
   * restarts the timer with the row's details. With an optional jira key a
   * picked suggestion's key rides onto the new run (Jira mode, ticket 05).
   * Resolves once the run is live; it never rejects — a failed save is
   * logged and the run stays idle.
   */
  start(
    description: string = this.draft().description,
    tagIds: number[] = this.draft().tagIds,
    projectId: number | null = this.draft().projectId,
    jiraKey: string = this.draft().jiraKey,
  ): Promise<void> {
    if (this.running()) {
      // stop() resolves only after the old entry is written and the session
      // row cleared; the new start() must land after that, or its session
      // upsert would be wiped by the stale clear(). The row's details take
      // over — including the Jira key.
      return this.stop().then(() =>
        this.start(description, tagIds, projectId, jiraKey),
      );
    }
    const entry: RunningEntry = {
      description: description.trim(),
      startedAt: this.now(),
      projectId,
      tagIds,
      token: newRunToken(),
      // the key is editable only once the mode is on; a plain start begins without one
      jiraKey,
    };
    const generation = ++this.startGeneration;
    const work = (async () => {
      try {
        await this.session.save(entry); // the row lands first: durable truth
      } catch (err: unknown) {
        // No row, no run: a crash would otherwise leave a live, unrestorable run.
        console.error(
          "Failed to save the running session; the run did not start",
          err,
        );
        return;
      }
      if (this.startGeneration !== generation) return; // superseded by a newer start
      this.running.set(entry);
      this.elapsed.set(0);
      this.draft.set(emptyDraft());
      this.startClock();
      if (this.startGeneration === generation) this.pendingStart = null;
      // Automatic rule trigger: a start with a Jira key applies the matching
      // rule. The run has no ledger row yet (stop() writes it), so the result
      // lands on the session row this start just persisted — never blocking the
      // run, and dropped if a newer start superseded this one.
      if (jiraKey.trim() !== "") this.applyRulesToRun(entry, generation);
    })();
    this.pendingStart = work;
    return work;
  }

  /** Advances elapsed from the clock; no-op while idle. */
  tick(): void {
    const r = this.running();
    if (r) this.elapsed.set(Math.max(0, this.now() - r.startedAt));
  }

  /**
   * Stops the current run and persists it as an entry. The session row is
   * the source of truth — start() wrote it before the run went live — so the
   * entry is written from the row (falling back to the in-memory copy if the
   * read fails). The row stays the source of truth until the entry write has
   * landed; on create failure it survives so a restart restores instead of
   * silently losing the session (user can stop again).
   */
  stop(): Promise<void> {
    const r = this.running();
    if (!r) return Promise.resolve();
    this.stopClock();
    // The field is cleared on stop: the run's key already lands on the entry
    // (normalized above), so the idle draft starts fresh for the next run.
    this.draft.update((d) => ({ ...d, jiraKey: "" }));
    this.running.set(null);
    this.elapsed.set(0);

    // A rule apply may still be in flight (it starts fire-and-forget on start).
    // Wait for it so a quick stop does not silently drop the result: the apply
    // never rejects (its failure toasts), and its remembered result is merged
    // into the entry written below.
    const settleRules = this.ruleApplyWork
      ? settleRuleApply(this.ruleApplyWork)
      : Promise.resolve();
    let source: RunningEntry = r;
    // The session row is the source of truth — start() wrote it before the
    // run went live; the in-memory copy is the fallback if the read fails.
    return settleRules
      .then(() => this.session.get())
      .then((row) => {
        if (row) source = row;
      })
      .catch((err: unknown) =>
        console.error(
          "Failed to read the running session; the entry is written from the in-memory copy",
          err,
        ),
      )
      .then(() => {
        // stored in exact whole seconds
        const duration = Math.max(
          0,
          Math.round((this.now() - source.startedAt) / 1000),
        );
        // The rule's result rides onto the entry even when the session row was
        // read before the apply's late persist landed (or the promotion was
        // skipped because this stop already cleared the run).
        const applied =
          this.ruleResult?.token === r.token ? this.ruleResult.result : null;
        return this.entries.create({
          description: source.description,
          startedAt: toLocalIso(new Date(source.startedAt)),
          duration,
          projectId: applied ? applied.projectId : source.projectId,
          tagIds: applied ? applied.tagIds : source.tagIds,
          jiraKey: source.jiraKey,
          idempotencyKey: source.token || null,
        });
      })
      .then(async () => {
        // The session row stays the source of truth until the entry write has
        // landed; on create failure it survives so a restart restores instead
        // of silently losing the session (user can stop again).
        // A rule-apply persist fired just before the stop must land before the
        // clear, or the clear could win and leave a phantom session row.
        await this.persistWork;
        await this.session.clear();
        await this.store.refresh();
      })
      .catch((err: unknown) =>
        console.error(
          "Failed to save the stopped entry; the session row was kept, so a restart can retry",
          err,
        ),
      );
  }

  /**
   * Idempotent boot hook: restores the running entry from the
   * running_session table if a previous session never stopped it.
   */
  async restore(): Promise<void> {
    // Start the read immediately — a deferred read would miss an in-test fake
    // that the caller resolves while this awaits — then wait for a start in
    // flight: it will set the running entry itself, and must win over the row.
    const entryPromise = this.session.get();
    await (this.pendingStart ?? Promise.resolve());
    if (this.running()) return;
    const entry = await entryPromise;
    // Re-check after the await: a timer started while the session read was
    // in flight must not be overwritten by the stale row.
    if (!entry || this.running()) return;
    // The stop's entry write carries the run's token. If it landed before a
    // crash (and the session clear did not), the entry is already in the
    // ledger — consuming the stale session instead of re-running it keeps the
    // next stop from writing a duplicate.
    if (entry.token && (await this.entries.keyExists(entry.token))) {
      if (this.running()) return; // a fresh run took the session row meanwhile
      console.info("consuming stale running session; its entry already landed");
      await this.session.clear();
      return;
    }
    // Pre-token legacy row: give it a token so this run's stop is crash-safe.
    if (!entry.token) {
      entry.token = newRunToken();
      await this.session
        .save(entry)
        .catch((err: unknown) =>
          console.error(
            "Failed to re-tokenize the restored session; a crash before its stop could write a duplicate",
            err,
          ),
        );
    }
    this.running.set(entry);
    this.startClock();
    this.tick(); // catch the display up immediately, not on the next tick
  }

  /** While running edits the running entry; while idle writes the draft. */
  setDescription(v: string): void {
    const r = this.running();
    if (r) {
      const next = { ...r, description: v };
      this.running.set(next);
      this.persist(next);
    } else {
      this.draft.update((d) => ({ ...d, description: v }));
    }
  }

  setTags(ids: number[]): void {
    const r = this.running();
    if (r) {
      const next = { ...r, tagIds: ids };
      this.running.set(next);
      this.persist(next);
    } else {
      this.draft.update((d) => ({ ...d, tagIds: ids }));
    }
  }

  setProject(id: number | null): void {
    const r = this.running();
    if (r) {
      const next = { ...r, projectId: id };
      this.running.set(next);
      this.persist(next);
    } else {
      this.draft.update((d) => ({ ...d, projectId: id }));
    }
  }

  /**
   * Edits the running entry's Jira key; while idle it writes the draft's
   * pending key, which start() promotes onto the new run. The key stays
   * raw here; the entries service normalizes (or discards) it when the stop
   * writes the entry. The session row is re-persisted so a restart restores
   * the typed key.
   */
  setJiraKey(v: string): void {
    const r = this.running();
    if (!r) {
      this.draft.update((d) => ({ ...d, jiraKey: v }));
      return;
    }
    const next = { ...r, jiraKey: v };
    this.running.set(next);
    this.persist(next);
    // Identity changed mid-run: fire the rules for the new key too — the same
    // fire-and-forget path start() uses, so the project/tags show on the run.
    // Deduped per normalized identity; invalid or empty keys fire nothing (the
    // start-time gate is silent about those too).
    const identity = normalizeJiraKey(v);
    if (identity === null) return;
    if (
      this.ruleAppliedKey?.token === r.token &&
      this.ruleAppliedKey.key === identity
    ) {
      return;
    }
    this.applyRulesToRun(next, this.startGeneration);
  }

  /**
   * Changes the running entry's start time (no-op while idle). Elapsed is
   * timestamp-derived, so wall-clock time spent editing counts into the new
   * elapsed automatically; the session row is re-persisted so a restart
   * restores the corrected start.
   */
  setStartedAt(ts: number): void {
    const r = this.running();
    if (!r) return;
    const next = { ...r, startedAt: ts };
    this.running.set(next);
    this.tick(); // catch the display up immediately
    this.persist(next);
  }

  /**
   * Applies the Jira rules to a starting run (fire-and-forget). The applied
   * project/tags are promoted onto the run and re-persisted, so the session row
   * a restart restores carries them and stop() writes them onto the entry. The
   * result is remembered per run token even when the promotion is skipped (run
   * stopped first): stop() merges it into the entry it writes.
   */
  private applyRulesToRun(entry: RunningEntry, generation: number): void {
    this.ruleApplyWork = applyRulesOnTimerStart(
      this.ruleApply,
      entry,
      (result: RunRuleResult) => {
        // remembered for stop()'s entry write, whatever happens to the run
        this.ruleResult = { token: entry.token, result };
        // the run's rules have now applied for this key identity: a later edit
        // to the same one must not re-fire
        const identity = normalizeJiraKey(entry.jiraKey);
        if (identity !== null) {
          this.ruleAppliedKey = { token: entry.token, key: identity };
        }
        const running = this.running();
        if (running?.token !== entry.token) return;
        if (this.startGeneration !== generation) return;
        const next: RunningEntry = {
          ...running,
          projectId: result.projectId,
          tagIds: result.tagIds,
        };
        this.running.set(next);
        this.persist(next);
      },
    );
  }

  private startClock(): void {
    if (this.clock !== null) clearInterval(this.clock);
    this.clock = setInterval(() => this.tick(), 500);
  }

  private stopClock(): void {
    if (this.clock !== null) {
      clearInterval(this.clock);
      this.clock = null;
    }
  }

  private persist(entry: RunningEntry): void {
    this.persistWork = this.session.save(entry).catch((err: unknown) => {
      console.error(
        "Failed to save the running session; a restart will not restore it",
        err,
      );
    });
  }
}

/**
 * Waits for a rule apply to settle, bounded: the apply never rejects (its
 * failure toasts), but a hung Jira call must not block stop()'s ledger write —
 * after `RULE_APPLY_SETTLE_MS` the wait gives up and the entry is written
 * without the rule's result (the old behavior).
 */
function settleRuleApply(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    work.catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RULE_APPLY_SETTLE_MS);
    }),
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}
