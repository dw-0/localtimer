import {
  Injectable,
  afterNextRender,
  computed,
  inject,
  signal,
} from "@angular/core";
import { dayOf, dayShift, monthOf, weekOf } from "../app/core/time";
import { safeRun } from "../app/shared/errors";
import { Project, Tag, TimeEntry } from "./domain";
import { EntriesService, WINDOW_DAYS } from "./entries.service";
import { ProjectsService } from "./projects.service";
import { type RunningEntry } from "./session.service";
import { TagsService } from "./tags.service";

/** A period the totals cover; the views of the header's total button. */
export type TotalView = "day" | "week" | "month";

/**
 * The one reference-data store between the data services and the views:
 * loaded entries (a day-aligned window, extended via loadOlder),
 * tags/projects as signals, plus race-guarded refresh().
 * Consumers read the signals; every mutation path calls refresh().
 */

@Injectable({ providedIn: "root" })
export class TimeStore {
  private readonly entriesService = inject(EntriesService);
  private readonly tagsService = inject(TagsService);
  private readonly projectsService = inject(ProjectsService);

  readonly entries = signal<TimeEntry[]>([]);
  readonly tags = signal<Tag[]>([]);
  readonly projects = signal<Project[]>([]);
  /** Oldest calendar day currently loaded (cursor for loadOlder); null before the first refresh. */
  readonly oldestLoadedDay = signal<string | null>(null);
  /** Whether entries exist before the loaded range. */
  readonly hasOlder = signal(false);
  /** loadOlder in flight. */
  readonly loadingOlder = signal(false);
  /** Whether the DB has any entries at all (the loaded window may be empty). */
  readonly hasEntries = signal(false);

  private readonly tagIndex = computed(
    () => new Map(this.tags().map((t) => [t.id, t])),
  );
  private readonly projectIndex = computed(
    () => new Map(this.projects().map((p) => [p.id, p])),
  );

  /** Seconds across all of today's entries. */
  readonly dayTotal = computed(() => {
    const today = dayOf(new Date());
    return this.entries().reduce(
      (sum, e) => (dayOf(e.startedAt) === today ? sum + e.duration : sum),
      0,
    );
  });

  /** Seconds across all entries of the current (Mon-Sun) week. */
  readonly weekTotal = computed(() => {
    const monday = new Date();
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const start = dayOf(monday);
    const sunday = new Date(monday);
    sunday.setDate(sunday.getDate() + 6);
    const end = dayOf(sunday);
    return this.entries().reduce(
      (sum, e) =>
        dayOf(e.startedAt) >= start && dayOf(e.startedAt) <= end
          ? sum + e.duration
          : sum,
      0,
    );
  });

  /** Seconds across all entries of the current calendar month. */
  readonly monthTotal = computed(() => {
    const now = new Date();
    const start = dayOf(new Date(now.getFullYear(), now.getMonth(), 1));
    const end = dayOf(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    return this.entries().reduce(
      (sum, e) =>
        dayOf(e.startedAt) >= start && dayOf(e.startedAt) <= end
          ? sum + e.duration
          : sum,
      0,
    );
  });

  /**
   * The stored total of `view` plus the running entry's elapsed seconds when
   * its start sits in that period — the same convention the stored entries
   * follow, so the total stays continuous across a stop.
   */
  periodTotal(
    view: TotalView,
    live: RunningEntry | null,
    elapsedMs: number,
  ): number {
    const base =
      view === "day"
        ? this.dayTotal()
        : view === "week"
          ? this.weekTotal()
          : this.monthTotal();
    if (live === null) return base;
    const started = new Date(live.startedAt);
    const inView =
      view === "day"
        ? dayOf(started) === dayOf(new Date())
        : view === "week"
          ? weekOf(started) === weekOf(new Date())
          : monthOf(started) === monthOf(new Date());
    return base + (inView ? Math.floor(elapsedMs / 1000) : 0);
  }

  /** Pure lookup; undefined when the id is stale (deleted since the last refresh). */
  tagById(id: number): Tag | undefined {
    return this.tagIndex().get(id);
  }

  projectById(id: number): Project | undefined {
    return this.projectIndex().get(id);
  }

  /** The one stale-id display policy: unknown ids render as "?", colorless. */
  tagDisplay(id: number): Tag {
    return this.tagIndex().get(id) ?? { id, label: "?", color: null };
  }

  projectDisplay(id: number): Project {
    return this.projectIndex().get(id) ?? { id, name: "?", color: null };
  }

  private loadId = 0;

  /**
   * Reload the loaded range (oldestLoadedDay .. now) plus tags/projects.
   * A refresh superseded by a newer one discards its stale result, so
   * overlapping refreshes never interleave.
   */
  async refresh(): Promise<void> {
    const id = ++this.loadId;
    const fromDay =
      this.oldestLoadedDay() ?? dayShift(dayOf(new Date()), -(WINDOW_DAYS - 1));
    const [entries, tags, projects, older, anyEntry] = await Promise.all([
      this.entriesService.listRange(fromDay),
      this.tagsService.listWithSourceField(),
      this.projectsService.list(),
      this.entriesService.hasOlder(fromDay),
      this.entriesService.hasAny(),
    ]);
    if (id !== this.loadId) return;
    this.entries.set(entries);
    this.tags.set(tags);
    this.projects.set(projects);
    // Cursor is the start of the loaded range, not the newest missing day:
    // pages must tile [rangeStart .. now] without gaps or overlaps.
    this.oldestLoadedDay.set(fromDay);
    this.hasOlder.set(older);
    this.hasEntries.set(anyEntry);
  }

  /**
   * Prepend the next window of older entries (scroll trigger).
   * Guarded: no-op without older data, a concurrent second call loads once.
   */
  async loadOlder(): Promise<void> {
    const beforeDay = this.oldestLoadedDay();
    if (this.loadingOlder() || !this.hasOlder() || beforeDay === null) return;
    const id = ++this.loadId;
    this.loadingOlder.set(true);
    try {
      const [page, older] = await Promise.all([
        this.entriesService.listOlderPage(beforeDay),
        this.entriesService.hasOlder(dayShift(beforeDay, -WINDOW_DAYS)),
      ]);
      if (id !== this.loadId) return;
      this.entries.update((cur) => [...page, ...cur]);
      // The page always starts exactly WINDOW_DAYS before beforeDay.
      this.oldestLoadedDay.set(dayShift(beforeDay, -WINDOW_DAYS));
      this.hasOlder.set(older);
    } finally {
      if (id === this.loadId) this.loadingOlder.set(false);
    }
  }

  constructor() {
    afterNextRender(() =>
      safeRun("Failed to load entries", () => this.refresh()),
    );
  }
}

/**
 * Append point for "Add entry": the max of (startedAt + duration) over the
 * entries of `day`, or midnight of `day` when the day has no entries.
 */
export function lastEntryEndForDay(entries: TimeEntry[], day: string): Date {
  let end: Date | null = null;
  for (const e of entries) {
    if (dayOf(e.startedAt) !== day) continue;
    const eEnd = new Date(new Date(e.startedAt).getTime() + e.duration * 1000);
    if (end === null || eEnd.getTime() > end.getTime()) end = eEnd;
  }
  if (end !== null) return end;
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}
