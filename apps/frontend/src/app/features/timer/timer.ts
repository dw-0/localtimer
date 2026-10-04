import { Injectable, InjectionToken, inject, signal } from "@angular/core";
import { EntriesService } from "../../../data/entries.service";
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

/** Injectable clock; specs replace it with a controllable now(). */
export const TIMER_CLOCK = new InjectionToken<() => number>("TIMER_CLOCK", {
  providedIn: "root",
  factory: () => Date.now,
});

/**
 * The running-entry machine: start/stop, elapsed display, persist-on-stop.
 * Views own the 500 ms interval and call tick() on it; tick() is a no-op
 * while idle, so the machine never outlives stop().
 */
@Injectable({ providedIn: "root" })
export class Timer {
  private readonly entries = inject(EntriesService);
  private readonly store = inject(TimeStore);
  private readonly now = inject(TIMER_CLOCK);

  readonly running = signal<RunningEntry | null>(null);
  /** ms since start; 0 when idle */
  readonly elapsed = signal(0);

  start(description: string, tagIds: number[], projectId: number | null): void {
    if (this.running()) return;
    this.running.set({ description, startedAt: this.now(), projectId, tagIds });
    this.elapsed.set(0);
  }

  /** Advances elapsed from the clock; no-op while idle. */
  tick(): void {
    const r = this.running();
    if (r) this.elapsed.set(Math.max(0, this.now() - r.startedAt));
  }

  stop(): void {
    const r = this.running();
    if (!r) return;
    // stored exact; display rounding is the settings feature's job
    const duration = Math.max(0, Math.round((this.now() - r.startedAt) / 1000));
    this.running.set(null);
    this.elapsed.set(0);
    void this.entries
      .create({
        description: r.description,
        startedAt: toLocalIso(new Date(r.startedAt)),
        duration,
        projectId: r.projectId,
        tagIds: r.tagIds,
      })
      .then(() => this.store.refresh())
      .catch(console.error);
  }

  setDescription(v: string): void {
    this.running.update((r) => (r ? { ...r, description: v } : r));
  }

  setTags(ids: number[]): void {
    this.running.update((r) => (r ? { ...r, tagIds: ids } : r));
  }

  setProject(id: number | null): void {
    this.running.update((r) => (r ? { ...r, projectId: id } : r));
  }
}
