import { Injectable, computed, inject, resource } from "@angular/core";
import { reportFailure } from "../app/shared/errors";
import { TimeEntry } from "./domain";
import { EntriesService } from "./entries.service";
import { TimeStore } from "./time-store";

/**
 * Autocomplete history for the description and Jira-key pickers: the newest
 * entry per (description, project) pair, and per non-empty Jira key.
 * Read-only — the pickers read it, entries write it.
 */
@Injectable({ providedIn: "root" })
export class HistoryStore {
  private readonly entriesService = inject(EntriesService);
  private readonly timeStore = inject(TimeStore);

  // Keyed on the entry cache: history covers the full history rather than the
  // loaded window, so it queries the DB, and reloads whenever the cache does.
  private readonly descriptions = resource({
    params: () => this.timeStore.entries(),
    loader: () => this.load(() => this.entriesService.suggestionHistory()),
  });
  private readonly keys = resource({
    params: () => this.timeStore.entries(),
    loader: () => this.load(() => this.entriesService.keyHistory()),
  });

  readonly suggestionHistory = computed(() => this.descriptions.value() ?? []);
  readonly keyHistory = computed(() => this.keys.value() ?? []);

  private async load(
    query: () => Promise<TimeEntry[]>,
  ): Promise<TimeEntry[]> {
    try {
      return await query();
    } catch (err) {
      reportFailure("Failed to load autocomplete history", err);
      return [];
    }
  }
}