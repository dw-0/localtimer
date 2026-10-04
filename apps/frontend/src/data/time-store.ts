import {
  Injectable,
  afterNextRender,
  computed,
  inject,
  signal,
} from "@angular/core";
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
      this.entriesService.list(),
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
