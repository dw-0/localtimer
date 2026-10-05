import { Injectable, InjectionToken, inject, signal } from "@angular/core";
import { EntriesService } from "../../../data/entries.service";
import { SettingsService } from "../../../data/settings.service";
import { TimeStore } from "../../../data/time-store";
import { toLocalIso } from "../../core/time";

/** What the running row edits while the timer ticks. */
export interface RunningEntry {
  description: string;
  /** epoch ms */
  startedAt: number;
  projectId: number | null;
  tagIds: number[];
}

/** settings-table key holding the running entry's JSON (no schema migration). */
const RUNNING_KEY = "running";

/** Injectable clock; specs replace it with a controllable now(). */
export const TIMER_CLOCK = new InjectionToken<() => number>("TIMER_CLOCK", {
  providedIn: "root",
  factory: () => Date.now,
});

/**
 * The running-entry machine: start/stop, elapsed display, persistence.
 * Owns its 500 ms tick interval, so any start path (header, entry-row play
 * button) gets a live display; tick() is a no-op while idle.
 *
 * Persistence: the running entry is written to the settings table on every
 * mutation, so a webview destruction (window close) or app restart restores
 * it — elapsed is timestamp-derived, so it stays correct across that.
 */
@Injectable({ providedIn: "root" })
export class Timer {
  private readonly entries = inject(EntriesService);
  private readonly store = inject(TimeStore);
  private readonly settings = inject(SettingsService);
  private readonly now = inject(TIMER_CLOCK);
  private clock: ReturnType<typeof setInterval> | null = null;

  readonly running = signal<RunningEntry | null>(null);
  /** ms since start; 0 when idle */
  readonly elapsed = signal(0);

  start(description: string, tagIds: number[], projectId: number | null): void {
    if (this.running()) return;
    const entry: RunningEntry = {
      description,
      startedAt: this.now(),
      projectId,
      tagIds,
    };
    this.running.set(entry);
    this.elapsed.set(0);
    this.startClock();
    this.persist(entry);
  }

  /** Advances elapsed from the clock; no-op while idle. */
  tick(): void {
    const r = this.running();
    if (r) this.elapsed.set(Math.max(0, this.now() - r.startedAt));
  }

  stop(): void {
    const r = this.running();
    if (!r) return;
    // stored in exact whole seconds
    const duration = Math.max(0, Math.round((this.now() - r.startedAt) / 1000));
    this.stopClock();
    this.running.set(null);
    this.elapsed.set(0);
    // The settings row stays the source of truth until the entry write has
    // landed; on create failure it survives so a restart restores instead
    // of silently losing the session (user can stop again).
    void this.entries
      .create({
        description: r.description,
        startedAt: toLocalIso(new Date(r.startedAt)),
        duration,
        projectId: r.projectId,
        tagIds: r.tagIds,
      })
      .then(async () => {
        await this.settings.delete(RUNNING_KEY);
        await this.store.refresh();
      })
      .catch(console.error);
  }

  /**
   * Idempotent boot hook: restores the running entry from the settings
   * table if a previous session never stopped it.
   */
  async restore(): Promise<void> {
    if (this.running()) return;
    const raw = await this.settings.get(RUNNING_KEY);
    if (!raw) return;
    try {
      const entry = JSON.parse(raw) as RunningEntry;
      this.running.set(entry);
      this.startClock();
      this.tick(); // catch the display up immediately, not on the next tick
    } catch (e) {
      console.error(e);
      await this.settings.delete(RUNNING_KEY); // corrupt row: drop it, don't fail every boot
    }
  }

  setDescription(v: string): void {
    const r = this.running();
    if (!r) return;
    const next = { ...r, description: v };
    this.running.set(next);
    this.persist(next);
  }

  setTags(ids: number[]): void {
    const r = this.running();
    if (!r) return;
    const next = { ...r, tagIds: ids };
    this.running.set(next);
    this.persist(next);
  }

  setProject(id: number | null): void {
    const r = this.running();
    if (!r) return;
    const next = { ...r, projectId: id };
    this.running.set(next);
    this.persist(next);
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
    void this.settings
      .set(RUNNING_KEY, JSON.stringify(entry))
      .catch(console.error);
  }
}
