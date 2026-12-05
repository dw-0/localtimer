import {
  Component,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  runInInjectionContext,
  signal,
  viewChild,
  type ElementRef,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideAlertTriangle,
  lucideCalendar,
  lucideExternalLink,
} from "@ng-icons/lucide";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmCalendar } from "@spartan-ng/helm/calendar";
import { HlmPopoverImports } from "@spartan-ng/helm/popover";
import {
  EntryGroup,
  TimeEntry,
  groupRepresentative,
  groupSyncState,
  jiraOutOfDate,
  jiraSynced,
} from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { HistoryStore } from "../../../data/history-store";
import { isValidJiraKey } from "../../../data/jira-key";
import {
  displayBilledTotal,
  isStale,
  rateFromSettings,
  type RoundingRate,
} from "../../../data/rounding";
import { TimeStore } from "../../../data/time-store";
import {
  clock,
  durationHm,
  durationHms,
  parseDuration,
  shortDay,
  toLocalIso,
} from "../../core/time";
import { DescriptionSuggestion } from "../../shared/description-suggestion.component";
import { safeRun } from "../../shared/errors";
import { JiraKeySuggestion } from "../../shared/jira-key-suggestion.component";
import { AppSettings } from "../settings/app-settings";
import { type Suggestion } from "../timer/description-suggestions";
import { type KeySuggestion } from "../timer/jira-key-suggestions";
import { endSeconds, retimeEndSeconds } from "./entry-edit-dialog.component";

/**
 * One inline row editor for a single entry (or a multi-entry group row):
 * description input + suggestion list, and — for a single entry — the
 * start/end/duration editor. The entry list's three row templates (group
 * row, child row, single-entry row) each carried their own copy; the
 * `descEditing`/`timeEditing` inputs keep the list's "at most one inline
 * editor at a time" rule, so a row entering edit mode closes the previous
 * one through the parent's anchor/id signals.
 *
 * Multi-root component: root 1 is the description column (the row's chip
 * row is projected into it), root 2 the time cell. The host row supplies
 * the play button itself.
 */
@Component({
  selector: "app-inline-entry-editor",
  providers: [
    provideIcons({
      lucideAlertTriangle,
      lucideCalendar,
      lucideExternalLink,
    }),
  ],
  imports: [
    NgIcon,
    HlmCalendar,
    HlmPopoverImports,
    DescriptionSuggestion,
    JiraKeySuggestion,
  ],
  // The row (group/child/single) is a flex container that right-aligns the
  // duration via its ml-auto and keeps the play button as a row-level flex
  // item. A host box would collapse all roots into one flex item, so flatten
  // the host into the row's layout.
  styles: [
    ":host { display: contents; }",
    // ng-icon is a custom element (display:inline by default) that inserts
    // the SVG via innerHTML. Make it an inline-flex container so the SVG
    // is centered within the element box, and the element itself centers
    // cleanly in the parent flex row via items-center.
    "ng-icon { display: inline-flex; align-items: center; justify-content: center; }",
  ],
  template: `
    <div
      class="flex min-h-12 min-w-0 flex-col justify-center gap-1.5"
      [class.flex-1]="descEditing() || keyEditing()">
      @if (descEditing()) {
        <app-desc-suggestion
          #descSuggestion
          [text]="descText()"
          (textChange)="onDescText($event)"
          [history]="historyStore.suggestionHistory()"
          ariaLabel="Edit description"
          inputClass="w-full rounded border border-border bg-background px-1 py-0.5 text-sm text-foreground"
          [stopClick]="true"
          [showJiraKey]="jiraMode()"
          (pick)="pickDescSuggestion($event)"
          (enter)="onDescEnter($event)"
          (escape)="cancelDescEdit()"
          (inputBlur)="commitDescEdit()" />
      } @else if (keyEditing()) {
        <!-- key-only editor: one input in the row, so no sibling can blur-commit it -->
        <app-jira-key-suggestion
          #keySuggestion
          [text]="keyText()"
          (textChange)="onKeyText($event)"
          [history]="historyStore.keyHistory()"
          [invalid]="keyInvalid()"
          inputClass="w-full rounded border border-border bg-background px-1 py-0.5 text-sm text-foreground"
          ariaLabel="Jira key"
          placeholder="Jira key (optional)"
          [stopClick]="true"
          (pick)="pickKeySuggestion($event)"
          (enter)="onKeyEnter($event)"
          (escape)="cancelKeyEdit()"
          (inputBlur)="commitKeyEdit()" />
      } @else {
        <span class="flex min-w-0 cursor-pointer items-center gap-1 text-sm">
          @if (showOpenJira()) {
            <button
              type="button"
              class="inline-flex shrink-0 items-center self-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-1"
              [attr.aria-label]="'Open Jira ticket: ' + subjectKey()"
              (click)="openJiraTicket(); $event.stopPropagation()">
              <ng-icon name="lucideExternalLink" class="size-3.5" />
            </button>
          }
          @if (jiraMode() && subjectKey()) {
            <span
              class="shrink-0 rounded px-0.5 hover:bg-muted-foreground/20 focus-visible:outline-1"
              tabindex="0"
              [title]="
                subjectSynced()
                  ? 'Locked while synced — remove the Jira link to change the key'
                  : null
              "
              [attr.aria-label]="
                subjectSynced()
                  ? 'Jira key (locked while synced)'
                  : 'Edit Jira key'
              "
              (click)="startKeyEdit(); $event.stopPropagation()"
              (keydown.enter)="startKeyEdit(); $event.stopPropagation()">
              {{ subjectKey() }}
            </span>
            <!-- Pure visual separator: not part of the key's hover/focus area -->
            <span
              class="pointer-events-none shrink-0 text-muted-foreground/60 select-none"
              aria-hidden="true"
              >|</span
            >
          }
          @if (jiraMode() && !subjectKey()) {
            <span
              class="shrink-0 rounded px-0.5 text-muted-foreground hover:bg-muted-foreground/20 focus-visible:outline-1"
              tabindex="0"
              [attr.aria-label]="'Add Jira key'"
              (click)="startKeyEdit(); $event.stopPropagation()"
              (keydown.enter)="startKeyEdit(); $event.stopPropagation()">
              + Add ticket
            </span>
          }
          <span
            class="min-w-0 truncate rounded px-0.5 hover:bg-muted-foreground/20 focus-visible:outline-1"
            tabindex="0"
            [attr.aria-label]="'Edit description'"
            (click)="startDescEdit(); $event.stopPropagation()"
            (keydown.enter)="startDescEdit(); $event.stopPropagation()">
            @if (desc()) {
              {{ desc() }}
            } @else {
              <span class="text-muted-foreground">+ Add details</span>
            }
          </span>
          @if (syncBadge(); as badge) {
            <span
              class="shrink-0 cursor-default rounded bg-muted px-1 text-xs text-muted-foreground"
              [attr.aria-label]="'Jira worklog synced'">
              {{ badge }}
            </span>
          }
        </span>
      }
      <ng-content />
    </div>
    @if (entry(); as e) {
      @if (timeEditing()) {
        <div
          class="time-edit ml-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-1 rounded bg-muted-foreground/15 px-1.5 py-1"
          tabindex="-1"
          (click)="$event.stopPropagation()"
          (keydown)="onTimeEditKeydown($event)"
          (focusout)="onTimeEditBlur($event)">
          <input
            #timeStartInput
            type="time"
            class="shrink-0 rounded border border-border bg-background px-1 py-0.5 text-sm text-foreground tabular-nums"
            [attr.aria-label]="'Start time'"
            [value]="timeEditStartHm()"
            (input)="onTimeEditStartChange($event)" />
          <hlm-popover class="shrink-0">
            <button
              hlmPopoverTrigger
              class="flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-sm text-foreground tabular-nums"
              [attr.aria-label]="'Pick start day'">
              <ng-icon name="lucideCalendar" class="size-3.5" />
              {{ timeEditStartDayLabel() }}
            </button>
            <hlm-popover-content *hlmPopoverPortal class="w-fit p-0">
              <hlm-calendar
                captionLayout="dropdown"
                class="rounded-md"
                [date]="timeEditStartCal()"
                [max]="maxDate"
                (dateChange)="onTimeEditStartDatePick($event)" />
            </hlm-popover-content>
          </hlm-popover>
          <span class="shrink-0 text-sm text-muted-foreground">→</span>
          <input
            type="time"
            class="shrink-0 rounded border border-border bg-background px-1 py-0.5 text-sm text-foreground tabular-nums"
            [attr.aria-label]="'End time'"
            [value]="timeEditEndClock()"
            (input)="onTimeEditEndChange($event)" />
          <hlm-popover class="shrink-0">
            <button
              hlmPopoverTrigger
              class="flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-sm text-foreground tabular-nums"
              [attr.aria-label]="'Pick end day'">
              <ng-icon name="lucideCalendar" class="size-3.5" />
              {{ timeEditEndDayLabel() }}
            </button>
            <hlm-popover-content *hlmPopoverPortal class="w-fit p-0">
              <hlm-calendar
                captionLayout="dropdown"
                class="rounded-md"
                [date]="timeEditEndCal()"
                [max]="maxDate"
                (dateChange)="onTimeEditEndDatePick($event)" />
            </hlm-popover-content>
          </hlm-popover>
          <input
            type="text"
            class="w-[9ch] shrink-0 rounded border border-border bg-background px-1 py-0.5 text-right text-sm text-foreground tabular-nums"
            [attr.aria-label]="'Duration'"
            [value]="timeEditDurText()"
            (input)="onTimeEditDurInput($event)"
            (blur)="onTimeEditDurBlur()" />
        </div>
      } @else {
        <span
          class="ml-auto flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-right text-sm text-foreground tabular-nums hover:bg-muted-foreground/15"
          tabindex="0"
          [attr.aria-label]="'Edit start, end and duration'"
          (click)="startEditTime(); $event.stopPropagation()"
          (keydown.enter)="startEditTime(); $event.stopPropagation()">
          @if (isStaleEntry(e)) {
            <ng-icon
              name="lucideAlertTriangle"
              class="mt-[3.5px] size-3.5 shrink-0 text-amber-500"
              title="Billed time is out of date — recompute"
              aria-label="Billed time is out of date">
            </ng-icon>
          }
          @if (e.billed !== null) {
            <span class="text-muted-foreground"
              >({{ timeFmtHm(e.billed) }})</span
            >
          }
          {{ timeFmt(e.duration) }}
        </span>
      }
    } @else {
      @if (group(); as g) {
        <span
          class="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-sm text-foreground tabular-nums">
          @if (groupHasStale(g)) {
            <ng-icon
              name="lucideAlertTriangle"
              class="mt-[3.5px] size-3.5 shrink-0 text-amber-500"
              title="Billed time is out of date — recompute"
              aria-label="Billed time is out of date">
            </ng-icon>
          }
          @if (groupBilledTotal(g); as bt) {
            <span class="text-muted-foreground">({{ timeFmtHm(bt) }})</span>
          }
          {{ timeFmt(g.totalSeconds) }}
        </span>
      }
    }
  `,
})
export class InlineEntryEditor {
  private readonly injector = inject(Injector);
  private readonly entries = inject(EntriesService);
  readonly store = inject(TimeStore);
  readonly historyStore = inject(HistoryStore);
  private readonly settings = inject(AppSettings);

  /** The current rate derived from the settings signals (null when off). */
  readonly currentRate = computed<RoundingRate | null>(() =>
    rateFromSettings(
      this.settings.roundingEnabled(),
      this.settings.roundingIncrement(),
      this.settings.roundingMode(),
    ),
  );

  /** Whether a single entry's billed snapshot is stale under the current rate. */
  isStaleEntry(e: TimeEntry): boolean {
    return isStale(e, this.currentRate());
  }

  /** The group's billed total, or null when any member has no billed value. */
  groupBilledTotal(g: EntryGroup): number | null {
    return displayBilledTotal(g.entries);
  }

  /** Whether any member of the group has a stale billed snapshot. */
  groupHasStale(g: EntryGroup): boolean {
    return g.entries.some((e) => this.isStaleEntry(e));
  }

  /** Jira mode: key field while editing, `KEY | description` in the display. */
  readonly jiraMode = this.settings.jiraMode;

  /** Multi-entry group (shared description, no time editing) or a single
   *  entry (child row, or a group with exactly one entry). */
  readonly subject = input.required<EntryGroup | TimeEntry>();
  /** A group subject has an `entries` array; an entry subject does not. */
  readonly isGroup = computed(() => "entries" in this.subject());
  readonly group = computed<EntryGroup | null>(() => {
    const s = this.subject();
    return "entries" in s ? s : null;
  });
  readonly entry = computed<TimeEntry | null>(() => {
    const s = this.subject();
    return "entries" in s ? null : s;
  });
  /** The list's "at most one description editor" rule, driven by its anchor. */
  readonly descEditing = input(false);
  /** The list's "at most one key editor" rule, driven by the same anchor.
   *  Key editing is its own mode with its own single input, so the
   *  description input's blur can never commit (or close) a key edit. */
  readonly keyEditing = input(false);
  /** The list's "at most one time editor" rule, driven by its timeEditId. */
  readonly timeEditing = input(false);

  /** Emitted when the row's description span is clicked; the list arms its
   *  description-edit anchor (at most one editor at a time). */
  readonly descEditStart = output<void>();
  readonly descEditEnd = output<void>();
  /** Same for the key span (the list arms its key-edit anchor). */
  readonly keyEditStart = output<void>();
  readonly keyEditEnd = output<void>();
  /** Same for the time cell (the list arms its time-edit id). */
  readonly timeEditOpen = output<void>();
  readonly timeEditClose = output<void>();
  /** Fires after a successful inline commit (the list refreshes its view). */
  readonly changed = output<void>();

  readonly descText = signal("");
  private readonly descOriginal = signal("");
  /** The entry's project/tags at edit start: a picked suggestion must only
   *  write them when they actually differ. */
  private readonly descOriginalProject = signal<number | null>(null);
  private readonly descOriginalTags = signal<number[]>([]);

  private readonly descSuggestion = viewChild(DescriptionSuggestion);
  private readonly keySuggestion = viewChild(JiraKeySuggestion);
  private readonly timeStartInput =
    viewChild<ElementRef<HTMLInputElement>>("timeStartInput");

  /** Both subjects carry the description shown in the row. */
  readonly desc = computed(() => this.subject().description);

  /** The subject's key: an entry's own key; a group's only when every
   *  child shares the same one (mixed keys show no key — groups hide nothing). */
  readonly subjectKey = computed(() => {
    const s = this.subject();
    if ("entries" in s) {
      const first = s.entries[0]?.jiraKey;
      return s.entries.length > 0 &&
        first !== null &&
        s.entries.every((e) => e.jiraKey === first)
        ? first
        : "";
    }
    return s.jiraKey ?? "";
  });

  /** Whether the "open in browser" button shows: Jira mode, a resolved key,
   *  and a configured base URL (so the button can never open an empty URL). */
  readonly showOpenJira = computed(
    () =>
      this.jiraMode() &&
      !!this.subjectKey() &&
      this.settings.jiraBase().trim() !== "",
  );

  /** Whether the subject's Jira link is active (worklog synced). A synced
   *  subject's key is locked — change it by removing the link first (Re-log → Remove).
   *  A group reads as synced only when every member is (groupSyncState). */
  readonly subjectSynced = computed(() => {
    if (!this.jiraMode()) return false;
    const e = this.entry();
    if (e) return jiraSynced(e);
    const g = this.group();
    return g !== null && groupSyncState(g) !== "unsynced";
  });

  /**
   * The synced badge (ticket 03): "→ {KEY} · synced" — or "out of date" when
   *  the subject was edited after the last sync (ticket 04). Both single
   *  entries and groups read their state off the same rule the "Log to Jira"
   *  label uses. Only in Jira mode.
   */
  readonly syncBadge = computed(() => {
    if (!this.jiraMode()) return null;
    const e = this.entry();
    if (e) {
      if (!jiraSynced(e)) return null;
      return `→ ${e.jiraIssueKey} · ${jiraOutOfDate(e) ? "out of date" : "synced"}`;
    }
    const g = this.group();
    if (!g) return null;
    const state = groupSyncState(g);
    if (state === "unsynced") return null;
    return `→ ${groupRepresentative(g).jiraIssueKey} · ${
      state === "out-of-date" ? "out of date" : "synced"
    }`;
  });

  readonly keyText = signal("");
  private readonly keyOriginal = signal("");
  readonly keyInvalid = computed(
    () => this.keyText() !== "" && !isValidJiraKey(this.keyText()),
  );
  onKeyText(v: string): void {
    this.keyText.set(v);
  }

  /** Opens the subject's Jira ticket in the system's default browser
   *  (<base>/browse/<key>). No-op when Jira mode is off, the subject has no
   *  key, or no base URL is configured. */
  openJiraTicket(): void {
    const key = this.subjectKey();
    const base = this.settings.jiraBase().trim().replace(/\/+$/, "");
    if (!key || !base) return;
    safeRun("Could not open the Jira ticket", async () => {
      const { open } = await import("@tauri-apps/plugin-shell");
      await open(`${base}/browse/${key}`);
    });
  }

  /** Key-only edit: the subject's key is the starting value. Locked while the
   *  subject is synced — the key is part of the synced worklog (atomic group). */
  startKeyEdit(): void {
    if (this.subjectSynced()) {
      toast.info(
        "Key is locked while synced — remove the Jira link (Re-log to Jira → Remove) to change it.",
      );
      return;
    }
    this.keyText.set(this.subjectKey());
    this.keyOriginal.set(this.subjectKey());
    this.keyEditStart.emit();
    this.focusLatestInput(() => this.keySuggestion());
  }

  /** Enter: the highlighted suggestion rides along when the list is open
   *  (only its key — the row's project is information for the timer flow,
   *  here the entry's project stays as set); otherwise the typed text
   *  commits. */
  onKeyEnter(picked: KeySuggestion | null): void {
    safeRun("Update failed", () =>
      this.commitKeyEdit(picked?.key ?? undefined),
    );
  }

  /** Picked suggestion: the (already UPPERCASE) key commits immediately. */
  pickKeySuggestion(s: KeySuggestion): void {
    safeRun("Update failed", () => this.commitKeyEdit(s.key));
  }

  /** Enter/blur/pick: persist the new key for every entry of the subject
   *  (a group's whole group). Invalid keys are dropped by the service.
   *  A no-op when nothing changed. */
  async commitKeyEdit(picked?: string): Promise<void> {
    if (!this.keyEditing()) return;
    this.keyEditEnd.emit();
    const raw = picked ?? this.keyText();
    if (raw === this.keyOriginal()) return;
    await this.entries.updateGroup(this.ids(), { jiraKey: raw });
    await this.store.refresh();
    this.changed.emit();
  }

  cancelKeyEdit(): void {
    if (!this.keyEditing()) return;
    this.keyEditEnd.emit();
  }

  // --- inline description edit --------------------------------------------

  startDescEdit(): void {
    const s = this.subject();
    this.descText.set(s.description);
    this.descOriginal.set(s.description);
    this.descOriginalProject.set(s.projectId);
    this.descOriginalTags.set(s.tagIds);
    // the subject's key: a picked suggestion's key is only adopted when it
    // actually differs (desc-only mode has no key input of its own)
    this.keyOriginal.set(this.subjectKey());
    this.descEditStart.emit();
    // `autofocus` in a template sets the property after insertion, which
    // browsers ignore — focus the freshly rendered input explicitly.
    this.focusLatestInput(() => this.descSuggestion());
  }

  onDescText(v: string): void {
    this.descText.set(v);
  }

  /** Enter: pick the highlighted suggestion if the list is open, else commit. */
  onDescEnter(s: Suggestion | null): void {
    if (s) safeRun("Update failed", () => this.pickDescSuggestion(s));
    else safeRun("Update failed", () => this.commitDescEdit());
  }

  /** Picked suggestion: its description, project and tags ride along —
   *  same as the header's picker. */
  async pickDescSuggestion(s: Suggestion): Promise<void> {
    this.descText.set(s.description);
    await this.commitDescEdit(s);
  }

  /** Enter/blur: persist the new description — with a picked suggestion's
   *  project + tags (and key, when it differs) riding along. A no-op when
   *  nothing changed. Key edits have their own mode (commitKeyEdit). */
  async commitDescEdit(picked?: {
    projectId: number | null;
    tagIds: number[];
    jiraKey: string | null;
  }): Promise<void> {
    if (!this.descEditing()) return;
    this.descEditEnd.emit();
    const v = this.descText();
    const descChanged = v !== this.descOriginal();
    const projectChanged =
      picked !== undefined && picked.projectId !== this.descOriginalProject();
    const tagsChanged =
      picked !== undefined &&
      picked.tagIds.join(",") !== this.descOriginalTags().join(",");
    // Jira mode: a picked suggestion is the full truth — its key (possibly
    // empty) is adopted when it differs from the subject's key, so a keyless
    // pick clears the key. Mode off: never (hidden keys stay hidden).
    const adoptJiraKey =
      picked !== undefined &&
      this.jiraMode() &&
      (picked.jiraKey ?? "") !== this.keyOriginal()
        ? (picked.jiraKey ?? "")
        : undefined;
    if (
      !descChanged &&
      !projectChanged &&
      !tagsChanged &&
      adoptJiraKey === undefined
    )
      return;
    await this.entries.updateGroup(this.ids(), {
      description: v,
      ...(adoptJiraKey !== undefined ? { jiraKey: adoptJiraKey } : {}),
      ...(picked !== undefined
        ? { projectId: picked.projectId, tagIds: picked.tagIds }
        : {}),
    });
    await this.store.refresh();
    this.changed.emit();
  }

  cancelDescEdit(): void {
    if (!this.descEditing()) return;
    this.descEditEnd.emit();
  }

  private ids(): number[] {
    const s = this.subject();
    return "entries" in s ? s.entries.map((e) => e.id) : [s.id];
  }

  // --- inline time edit (single entries only) ------------------------------

  /** Inline-edit the entry's start day/time, end day/time and duration. */
  startEditTime(): void {
    const e = this.entry();
    if (!e) return;
    this.timeStart.set(new Date(e.startedAt));
    this.timeEditDurSecs.set(e.duration);
    this.timeEditDurText.set(durationHms(e.duration));
    const end = this.endDate();
    if (end)
      this.timeEditEndDay.set(
        new Date(end.getFullYear(), end.getMonth(), end.getDate()),
      );
    this.timeEditOpen.emit();
    this.focusLatestInput(() => this.timeStartInput());
  }

  private readonly timeStart = signal<Date | null>(null);
  /** Bumped after a calendar pick/deselect so the calendar values emit a
   *  fresh reference (Brain clears its internal selection on click). */
  private readonly timeEditDateVersion = signal(0);
  private readonly timeEditDurSecs = signal(0);
  readonly timeEditDurText = signal("");
  /** The day the end time is interpreted on; only the day pickers change it.
   *  onTimeEditEndChange uses this instead of the live end day, so a transient
   *  keystroke that rolls the day forward (time before start) doesn't stick. */
  private readonly timeEditEndDay = signal<Date | null>(null);

  readonly endDate = computed(() => {
    const s = this.timeStart();
    return s ? new Date(s.getTime() + this.timeEditDurSecs() * 1000) : null;
  });
  readonly timeEditEndClock = computed(() => {
    const e = this.endDate();
    return e ? clock(e) : "";
  });
  readonly timeEditStartHm = computed(() => {
    const s = this.timeStart();
    return s ? clock(s) : "";
  });
  /** Calendar value for the start-day popover; a fresh reference after each
   *  pick so Brain re-asserts the highlight. */
  readonly timeEditStartCal = computed(() => {
    this.timeEditDateVersion();
    const s = this.timeStart();
    return s ? new Date(s.getFullYear(), s.getMonth(), s.getDate()) : null;
  });
  readonly timeEditEndCal = computed(() => {
    this.timeEditDateVersion();
    const e = this.endDate();
    return e ? new Date(e.getFullYear(), e.getMonth(), e.getDate()) : null;
  });
  readonly timeEditStartDayLabel = computed(() => {
    const s = this.timeStart();
    return s ? shortDay(s) : "";
  });
  readonly timeEditEndDayLabel = computed(() => {
    const e = this.endDate();
    return e ? shortDay(e) : "";
  });
  /** Future days are disabled in both calendars; today stays selectable. */
  readonly maxDate = new Date();
  readonly timeFmt = durationHms;
  /** Billed style (seconds dropped): 1800 s -> "00:30". */
  readonly timeFmtHm = durationHm;

  /** Start time is the edit granularity; keep the stored seconds unless the
   *  time actually changes (same rule as the edit dialog). */
  onTimeEditStartChange(e: Event): void {
    const v = (e.target as HTMLInputElement).value;
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    const s = this.timeStart();
    if (!m || !s) return;
    const n = new Date(s);
    n.setHours(+m[1], +m[2], v === clock(s) ? s.getSeconds() : 0, 0);
    this.timeStart.set(n);
  }

  /** Pick the start day (calendar); the time of day carries over, as in the
   *  edit dialog. */
  onTimeEditStartDatePick(d: Date | null): void {
    if (!d) {
      this.timeEditDateVersion.update((v) => v + 1);
      return;
    }
    const s = this.timeStart();
    if (!s) return;
    const n = new Date(s);
    n.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
    this.timeStart.set(n);
    // the end moves with the start; keep the editing day in sync
    const e = this.endDate();
    if (e)
      this.timeEditEndDay.set(
        new Date(e.getFullYear(), e.getMonth(), e.getDate()),
      );
  }

  /** End time is editable; duration becomes end - start (dialog semantics:
   *  keep the end day, roll forward when the time lands before the start). */
  onTimeEditEndChange(e: Event): void {
    const v = (e.target as HTMLInputElement).value;
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    const s = this.timeStart();
    const day = this.timeEditEndDay();
    if (!m || !s || !day) return;
    const secs = retimeEndSeconds(s, day, +m[1], +m[2]);
    this.timeEditDurSecs.set(secs);
    this.timeEditDurText.set(durationHms(secs));
  }

  /** Pick the end day (calendar, multi-day entries); keep the end time. */
  onTimeEditEndDatePick(d: Date | null): void {
    if (!d) {
      this.timeEditDateVersion.update((v) => v + 1);
      return;
    }
    const s = this.timeStart();
    const end = this.endDate();
    if (!s || !end) return;
    this.timeEditEndDay.set(
      new Date(d.getFullYear(), d.getMonth(), d.getDate()),
    );
    const secs = endSeconds(s, d, end.getHours(), end.getMinutes());
    this.timeEditDurSecs.set(secs);
    this.timeEditDurText.set(durationHms(secs));
  }

  onTimeEditDurInput(e: Event): void {
    const el = e.target as HTMLInputElement;
    // digits and ":" only, at most HH:MM:SS (same as the edit dialog)
    let v = el.value.replace(/[^0-9:]/g, "");
    const parts = v.split(":");
    if (parts.length > 3) v = parts.slice(0, 3).join(":");
    if (v !== el.value) el.value = v;
    this.timeEditDurText.set(v);
    // empty or unparseable text keeps the previous duration instead of zeroing
    if (v.trim()) {
      const secs = parseDuration(v);
      if (secs !== null) this.timeEditDurSecs.set(secs);
    }
  }

  /** Normalize the duration text to the parsed value on blur. */
  onTimeEditDurBlur(): void {
    this.timeEditDurText.set(durationHms(this.timeEditDurSecs()));
  }

  /** Enter commits, Escape cancels; the row's handlers must not see the key. */
  onTimeEditKeydown(e: KeyboardEvent): void {
    if (e.key === "Enter") {
      e.preventDefault();
      safeRun("Update failed", () => this.commitEditTime());
    } else if (e.key === "Escape") {
      this.cancelEditTime();
    }
    e.stopPropagation();
  }

  /** Leaving the editor commits; moving between its fields or into the open
   *  calendar popover does not. The popover opens + auto-focuses
   *  synchronously in real browsers, so `relatedTarget` on the focusout
   *  doesn't reliably say where focus lands — decide one tick later from the
   *  active element instead. */
  onTimeEditBlur(e: FocusEvent): void {
    const next = e.relatedTarget as Element | null;
    if (next?.closest(".time-edit")) return; // moved between fields
    setTimeout(() => {
      const ae = document.activeElement;
      if (
        ae instanceof Element &&
        (ae.closest(".time-edit") || ae.closest(".cdk-overlay-container"))
      )
        return;
      safeRun("Update failed", () => this.commitEditTime());
    }, 0);
  }

  /** Persist the edited start + duration; unchanged is a no-op. */
  async commitEditTime(): Promise<void> {
    if (!this.timeEditing()) return;
    this.timeEditClose.emit();
    const row = this.entry();
    const s = this.timeStart();
    if (!row || s === null) return;
    const entry = this.store.entries().find((e) => e.id === row.id);
    if (!entry) return;
    const startedAt = toLocalIso(s);
    if (
      startedAt === entry.startedAt &&
      this.timeEditDurSecs() === entry.duration
    )
      return;
    await this.entries.update(row.id, {
      startedAt,
      duration: this.timeEditDurSecs(),
    });
    await this.store.refresh();
    this.changed.emit();
  }

  cancelEditTime(): void {
    if (!this.timeEditing()) return;
    this.timeEditClose.emit();
  }

  // `autofocus` in a template sets the property after insertion, which browsers
  // ignore — focus the freshly rendered input explicitly.
  private focusLatestInput(
    getRef: () =>
      | ElementRef<HTMLInputElement>
      | HTMLElement
      | DescriptionSuggestion
      | JiraKeySuggestion
      | null
      | undefined,
  ): void {
    runInInjectionContext(this.injector, () =>
      afterNextRender(() => {
        const ref = getRef();
        if (!ref) return;
        if (
          ref instanceof DescriptionSuggestion ||
          ref instanceof JiraKeySuggestion
        ) {
          ref.focus();
          return;
        }
        // dev JIT hands back an ElementRef, AOT the element itself
        const el =
          ref instanceof HTMLElement
            ? (ref as unknown as HTMLInputElement)
            : ref.nativeElement;
        el?.focus();
        el?.select();
      }),
    );
  }
}
