import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideCalendar } from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmCalendar } from "@spartan-ng/helm/calendar";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmInputGroupImports } from "@spartan-ng/helm/input-group";
import { HlmLabel } from "@spartan-ng/helm/label";
import { HlmPopoverImports } from "@spartan-ng/helm/popover";
import { TimeEntry } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { TimeStore, lastEntryEndForDay } from "../../../data/time-store";
import {
  clock,
  dayOf,
  durationHms,
  pad2,
  parseDuration,
  toLocalIso,
} from "../../core/time";
import { reportFailure } from "../../shared/errors";
import { ProjectBadge } from "../projects/project-badge.component";
import { ProjectPicker } from "../projects/project-picker.component";
import { TagChip } from "../tags/tag-chip.component";
import { TagPicker } from "../tags/tag-picker.component";
import {
  describeSuggestions,
  type Suggestion,
} from "../timer/description-suggestions";

/**
 * What the opener passes to the dialog: with `entry` it edits that entry;
 * without one it adds a new entry to `day` (default: today), starting at
 * that day's append point (lastEntryEndForDay).
 */
export interface EntryEditContext {
  entry?: TimeEntry;
  day?: string;
}

@Component({
  selector: "app-entry-edit-dialog",
  providers: [provideIcons({ lucideCalendar })],
  imports: [
    HlmButton,
    HlmCalendar,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmInputGroupImports,
    HlmLabel,
    HlmPopoverImports,
    NgIcon,
    TagChip,
    ProjectBadge,
    TagPicker,
    ProjectPicker,
  ],
  templateUrl: "./entry-edit-dialog.component.html",
})
export class EntryEditDialog {
  private readonly ref = inject(BrnDialogRef<void>);
  readonly ctx = injectBrnDialogContext<EntryEditContext>();
  private readonly entries = inject(EntriesService);
  readonly store = inject(TimeStore);

  /** `entry` in the context -> edit mode; without -> add mode. */
  readonly isEdit = this.ctx.entry !== undefined;
  private readonly entry = this.ctx.entry;
  /** Add mode: the day the new entry appends to (from the opener, default today). */
  private readonly addDay = this.ctx.day ?? dayOf(new Date());

  readonly desc = signal(this.entry?.description ?? "");
  /** Add mode: seeded with the day's append point so it is visible and editable. */
  readonly start = signal(
    this.entry !== undefined
      ? new Date(this.entry.startedAt)
      : lastEntryEndForDay(this.store.entries(), this.addDay),
  );
  readonly tagIds = signal<number[]>([...(this.entry?.tagIds ?? [])]);
  readonly projectId = signal<number | null>(this.entry?.projectId ?? null);
  readonly confirming = signal(false);

  // --- description autocomplete (same source as the timer header) ----
  /** Value at focus time; suggestions only appear once the user actually
      changes it, so the autofocused input opens without a list for its
      own value. */
  private baselineDesc = "";
  readonly descFocused = signal(false);
  readonly activeSuggestion = signal(0);
  readonly suggestions = computed(() =>
    describeSuggestions(this.desc(), this.store.suggestionHistory()),
  );
  readonly showSuggestions = computed(
    () =>
      this.descFocused() &&
      this.desc() !== this.baselineDesc &&
      this.suggestions().length > 0,
  );

  /** Display text of the duration input; durSecs is its parsed value. */
  readonly durText = signal(
    this.entry !== undefined ? durationHms(this.entry.duration) : "",
  );
  private readonly durSecs = signal(this.entry?.duration ?? 0);

  /** Add mode: the entry must have a positive length, so an End time or a Duration is required. */
  readonly canAdd = computed(() => this.durSecs() > 0);

  private readonly initialHm =
    this.entry !== undefined
      ? timeHm(this.entry.startedAt)
      : clock(this.start());

  /** Bumped when the user deselects a day: an entry always keeps its day, so
      this makes datePart()/endDay() emit a fresh reference and the calendar
      re-asserts the highlight (Brain clears its internal selection on click). */
  private readonly dateVersion = signal(0);

  readonly durationSeconds = computed(() => this.durSecs());
  readonly end = computed(
    () => new Date(this.start().getTime() + this.durSecs() * 1000),
  );
  readonly endClock = computed(() => clock(this.end()));
  /** Future days are disabled in both calendars; today stays selectable. */
  readonly maxDate = new Date();
  readonly endDay = computed(() => {
    this.dateVersion();
    const e = this.end();
    return new Date(e.getFullYear(), e.getMonth(), e.getDate());
  });
  readonly datePart = computed(() => {
    this.dateVersion();
    const s = this.start();
    return new Date(s.getFullYear(), s.getMonth(), s.getDate());
  });
  readonly timeValue = computed(() => {
    const d = this.start();
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  });
  readonly startDayText = computed(() => this.mdY(this.start()));
  readonly endDayText = computed(() => this.mdY(this.end()));

  /** Hint shown under start/end: local date as dd.mm.yyyy. */
  private mdY(d: Date): string {
    return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`;
  }

  onDatePick(d: Date | null): void {
    if (!d) {
      this.dateVersion.update((v) => v + 1);
      return;
    }
    if (this.entry === undefined) {
      // Add mode: the entry appends after the picked day's last entry, so the
      // start re-seeds to that day's append point (not the previous time-of-day).
      this.start.set(lastEntryEndForDay(this.store.entries(), dayOf(d)));
    } else {
      this.start.update((s) => {
        const n = new Date(s);
        n.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
        return n;
      });
    }
  }

  onTimeChange(v: string): void {
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    if (!m) return;
    // minutes are the edit granularity; keep the stored seconds unless the
    // time actually changes (exact-second data must not be silently lost)
    this.start.update((s) => {
      const n = new Date(s);
      n.setHours(+m[1], +m[2], v === this.initialHm ? s.getSeconds() : 0, 0);
      return n;
    });
  }

  onDurInput(e: Event): void {
    const el = e.target as HTMLInputElement;
    // digits and ":" only, at most HH:MM:SS
    let v = el.value.replace(/[^0-9:]/g, "");
    const parts = v.split(":");
    if (parts.length > 3) v = parts.slice(0, 3).join(":");
    if (v !== el.value) el.value = v;
    this.durText.set(v);
    // empty or unparseable text keeps the previous duration instead of zeroing it
    if (v.trim()) {
      const secs = parseDuration(v);
      if (secs !== null) this.durSecs.set(secs);
    }
  }

  onDurChange(): void {
    this.durText.set(durationHms(this.durSecs()));
  }

  /** End time is editable; duration becomes end - start. */
  onEndChange(v: string): void {
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    if (!m) return;
    // keep the picked end day; only roll to the next one when the new time
    // lands before the start
    const e = this.end();
    const day = new Date(e.getFullYear(), e.getMonth(), e.getDate());
    const secs = retimeEndSeconds(this.start(), day, +m[1], +m[2]);
    this.durSecs.set(secs);
    this.durText.set(durationHms(secs));
  }

  /** Pick the end day (enables multi-day entries); keep the end time. */
  onEndDatePick(d: Date | null): void {
    if (!d) {
      this.dateVersion.update((v) => v + 1);
      return;
    }
    const e = this.end();
    this.durSecs.set(endSeconds(this.start(), d, e.getHours(), e.getMinutes()));
    this.durText.set(durationHms(this.durSecs()));
  }

  onDescFocus(): void {
    this.descFocused.set(true);
    this.baselineDesc = this.desc();
  }

  onDescInput(v: string): void {
    this.desc.set(v);
    this.descFocused.set(true);
    this.activeSuggestion.set(0);
  }

  onDescKeydown(e: KeyboardEvent): void {
    if (!this.showSuggestions()) return;
    const n = this.suggestions().length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      this.activeSuggestion.update((i) => (i + d + n) % n);
    } else if (e.key === "Escape") {
      this.descFocused.set(false);
    } else if (e.key === "Enter") {
      const s = this.suggestions()[this.activeSuggestion()];
      if (s) this.pickSuggestion(s);
    }
  }

  /** Apply the picked suggestion; its project and tags ride along. */
  pickSuggestion(s: Suggestion): void {
    this.desc.set(s.description);
    this.projectId.set(s.projectId);
    this.tagIds.set(s.tagIds);
    this.descFocused.set(false);
  }

  close(): void {
    this.ref.close();
  }

  async save(): Promise<void> {
    const fields = {
      description: this.desc(),
      startedAt: toLocalIso(this.start()),
      duration: this.durationSeconds(),
      projectId: this.projectId(),
      tagIds: this.tagIds(),
    };
    try {
      if (this.entry !== undefined) {
        await this.entries.update(this.entry.id, fields);
      } else {
        await this.entries.create(fields);
      }
      await this.store.refresh();
    } catch (err) {
      // the dialog stays open on failure; the toast is the user-visible cue
      reportFailure("Save failed", err);
      return;
    }
    this.ref.close();
  }

  async confirmDelete(): Promise<void> {
    if (this.entry === undefined) return;
    try {
      await this.entries.remove(this.entry.id);
      await this.store.refresh();
    } catch (err) {
      reportFailure("Delete failed", err);
      return;
    }
    this.ref.close();
  }
}

function timeHm(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Seconds from `start` to `day` at local `h:m`, clamped to >= 0. */
export function endSeconds(
  start: Date,
  day: Date,
  h: number,
  m: number,
): number {
  const end = new Date(day);
  end.setHours(h, m, 0, 0);
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
}

/**
 * Duration from `start` to `day` at local `h:m`, rolling `day` forward one
 * day when the result would be zero or negative (new time before start).
 */
export function retimeEndSeconds(
  start: Date,
  day: Date,
  h: number,
  m: number,
): number {
  let secs = endSeconds(start, day, h, m);
  if (secs <= 0) {
    const next = new Date(day);
    next.setDate(next.getDate() + 1);
    secs = endSeconds(start, next, h, m);
  }
  return secs;
}
