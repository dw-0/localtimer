import {
  Injectable,
  afterNextRender,
  computed,
  inject,
  signal,
} from "@angular/core";
import { dayOf } from "../app/core/time";
import { Project, Tag, TimeEntry } from "./domain";
import { EntriesService } from "./entries.service";
import { ProjectsService } from "./projects.service";
import { TagsService } from "./tags.service";

/**
 * The one reference-data store between the data services and the views:
 * current entries/tags/projects as signals, plus a race-guarded refresh().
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
   * Reload all three lists. A refresh superseded by a newer one discards its
   * stale result, so overlapping refreshes never interleave.
   */
  async refresh(): Promise<void> {
    const id = ++this.loadId;
    const [entries, tags, projects] = await Promise.all([
      this.entriesService.listAll(),
      this.tagsService.list(),
      this.projectsService.list(),
    ]);
    if (id !== this.loadId) return;
    this.entries.set(entries);
    this.tags.set(tags);
    this.projects.set(projects);
  }

  constructor() {
    afterNextRender(() => void this.refresh());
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
