import {
  Component,
  computed,
  inject,
  input,
  model,
  output,
  signal,
  viewChild,
  type ElementRef,
} from "@angular/core";
import { TimeEntry } from "../../data/domain";
import { TimeStore } from "../../data/time-store";
import { normalizeJiraKey } from "../../data/jira-key";
import { JiraKeyValidation } from "../../data/jira.service";
import { ProjectBadge } from "../features/projects/project-badge.component";
import {
  keySuggestions,
  projectForKey,
  type KeySuggestion,
} from "../features/timer/jira-key-suggestions";
/** One row of the optional assigned-tickets section (header, ticket 04). */
export interface AssignedSuggestion {
  key: string;
  /** Rendered as `KEY — Summary`, truncated to one line. */
  label?: string;
  /**
   * The project the host resolved for this row (e.g. the Jira rule that maps
   * the key's project segment). `null`/absent = the host has no opinion; the
   * ledger history is the fallback below.
   */
  projectId?: number | null;
}
/**
 * State of the optional assigned section; `null` = section off (hosts that
 * pass nothing keep the plain single-section autocomplete, unchanged):
 *  - loading: fetch in flight, no rows yet → status row "Lade…"
 *  - empty:   fetch done, nothing assigned → "Nichts zugewiesen",
 *             the "more…" row is hidden
 *  - error:   fetch failed without rows → "Laden fehlgeschlagen" (passive)
 *  - nopat:   no PAT connected → the single row "Jira verbinden"
 *  - ok:      rows are current → no status row
 */
export type AssignedListStatus =
  "loading" | "empty" | "error" | "ok" | "nopat" | null;

/**
 * The one interaction layer for Jira-key autocomplete: input + list +
 * keyboard, same mechanism as the description suggestions but suggesting
 * keys only (unique existing keys, substring match, most recent first,
 * max `limit`). Picks and Enters emit the UPPERCASE-normalized key, ready
 * to apply. Optionally (header, ticket 04) a second section below a
 * separator lists assigned Jira tickets (`KEY — Summary`) plus a "more…"
 * (or "Jira verbinden") action row; one listbox, one flattened keyboard
 * series over both sections — the separator and the status row are pure
 * visuals and never focusable. The host decides what Enter/Escape/blur mean:
 *  - `pick`      — a row was clicked; the component closes the list first
 *  - `enter`     — the highlighted key when the list is open, else null
 *  - `escape`    — only when the list was already closed
 *  - `inputBlur` — focus left the input
 */
@Component({
  selector: "app-jira-key-suggestion",
  imports: [ProjectBadge],
  template: `
    <div class="relative min-w-0">
      <input
        #input
        type="text"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="characters"
        spellcheck="false"
        [class]="inputClass()"
        [class.border-destructive]="invalid()"
        [attr.data-spartan-invalid]="invalid() ? 'true' : null"
        [placeholder]="placeholder()"
        [attr.aria-label]="ariaLabel() || null"
        [value]="text()"
        [disabled]="disabled()"
        (input)="onInput($event)"
        (focus)="onFocus()"
        (blur)="onBlur()"
        (keydown)="onKeydown($event)"
        (click)="onInputClick($event)" />
      @if (showSuggestions()) {
        <ul
          role="listbox"
          class="absolute top-full left-0 z-50 mt-1 max-h-72 w-full max-w-[80vw] min-w-96 overflow-auto rounded-md border bg-popover text-popover-foreground shadow-md"
          [attr.aria-busy]="assignedBusy() ? 'true' : null">
          @for (k of suggestions(); let i = $index; track k.key) {
            <li
              [attr.role]="'option'"
              [attr.aria-selected]="i === activeSuggestion()">
              <button
                type="button"
                class="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
                [class.bg-muted]="i === activeSuggestion()"
                (mousedown)="$event.preventDefault()"
                (click)="pickAt(i, k); $event.stopPropagation()">
                <span class="min-w-0 flex-1 truncate tabular-nums">{{
                  k.key
                }}</span>
                @if (k.projectId !== null) {
                  <span class="shrink-0">
                    <app-project-badge
                      [project]="store.projectDisplay(k.projectId)" />
                  </span>
                }
              </button>
            </li>
          }
          @if (sectionOn()) {
            <li class="border-t border-border" aria-hidden="true"></li>
            @for (
              r of assignedRowsWithProject();
              let a = $index;
              track r.key
            ) {
              <li
                [attr.role]="'option'"
                [attr.aria-selected]="
                  suggestions().length + a === activeSuggestion()
                "
                [class.opacity-60]="assignedBusy()">
                <button
                  type="button"
                  class="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
                  [class.bg-muted]="
                    suggestions().length + a === activeSuggestion()
                  "
                  (mousedown)="$event.preventDefault()"
                  (click)="pickAssigned(a, r); $event.stopPropagation()">
                  <span class="shrink-0 font-medium tabular-nums">{{
                    r.key
                  }}</span>
                  @if (r.label) {
                    <span class="min-w-0 truncate text-muted-foreground">
                      — {{ r.label }}</span
                    >
                  }
                  @if (r.projectId !== null) {
                    <span class="shrink-0">
                      <app-project-badge
                        [project]="store.projectDisplay(r.projectId)" />
                    </span>
                  }
                </button>
              </li>
            }
            @if (assignedRows().length === 0 && assignedStatus() !== "nopat") {
              <li
                class="px-3 py-2 text-sm text-muted-foreground"
                aria-hidden="true">
                {{ assignedStatusText() }}
              </li>
            }
            @if (actionRow()) {
              <li
                [attr.role]="'option'"
                [attr.aria-selected]="
                  suggestions().length + assignedRows().length ===
                  activeSuggestion()
                "
                [class.opacity-60]="assignedBusy()">
                <button
                  type="button"
                  class="w-full px-3 py-2 text-left text-sm hover:bg-muted"
                  [class.bg-muted]="
                    suggestions().length + assignedRows().length ===
                    activeSuggestion()
                  "
                  (mousedown)="$event.preventDefault()"
                  (click)="pickAction(); $event.stopPropagation()">
                  {{ actionLabel() }}
                </button>
              </li>
            }
          }
        </ul>
      } @else if (validation(); as v) {
        <div
          class="absolute top-full left-0 z-40 mt-1 max-h-28 w-64 max-w-[80vw] overflow-hidden rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md">
          @switch (v.state) {
            @case ("checking") {
              <span class="text-muted-foreground">Checking…</span>
            }
            @case ("ok") {
              <span class="block break-words">
                {{ v.summary }}
                @if (v.status) {
                  <span class="text-muted-foreground"> · {{ v.status }}</span>
                }
              </span>
            }
            @case ("notfound") {
              <span class="text-destructive">Issue not found or no access</span>
            }
            @case ("error") {
              <span class="text-muted-foreground">No connection</span>
            }
          }
        </div>
      }
    </div>
  `,
})
export class JiraKeySuggestion {
  readonly store = inject(TimeStore);
  private readonly inputRef =
    viewChild.required<ElementRef<HTMLInputElement>>("input");

  /** Live text; the host binds it to its own state. */
  readonly text = model<string>("");
  /** The entry history to suggest keys from. */
  readonly history = input<TimeEntry[]>([]);
  /** Max rows for the key (history) section. */
  readonly limit = input(10);
  /** Rows of the optional assigned section; ignored while it is off. */
  readonly assignedRows = input<AssignedSuggestion[]>([]);
  /** State of the optional assigned section; `null` = off. */
  readonly assignedStatus = input<AssignedListStatus>(null);
  /** Subtle busy signal: the background revalidation is in flight. */
  readonly assignedBusy = input(false);
  readonly placeholder = input("");
  readonly ariaLabel = input("");
  /** Full styling for the plain <input>; no hidden base classes. */
  readonly inputClass = input("");
  /** Inline row editors swallow the click so the row-level handler never fires. */
  readonly stopClick = input(false);
  /** Non-empty and invalid: highlight the field (the host validates). */
  readonly invalid = input(false);
  /** Locked (non-editable): a synced entry's key — change it by removing the link first. */
  readonly disabled = input(false);
  /**
   * The on-blur identity-check status to show under the field (ticket 05):
   * the resolved ticket's summary + status, "not found", or a connection
   * error. Null = no status — the offline inline row leaves it null, so it
   * renders nothing there.
   */
  readonly validation = input<JiraKeyValidation | null>(null);

  readonly pick = output<KeySuggestion>();
  readonly enter = output<KeySuggestion | null>();
  readonly escape = output<void>();
  readonly inputBlur = output<void>();
  /** The input gained focus (the header runs the assigned SWR here). */
  readonly inputFocus = output<void>();
  /** The action row was picked (Enter or click): "more…" or "Jira verbinden". */
  readonly actionSelected = output<void>();

  private readonly focused = signal(false);
  /** Value at focus time; the list opens on a real change only, not on
   *  focusing an input that already holds a matching key. */
  private baseline = "";
  readonly activeSuggestion = signal(0);
  readonly suggestions = computed(() =>
    keySuggestions(this.text(), this.history(), this.limit()),
  );
  /** The assigned section is on as soon as the host reports a state. */
  readonly sectionOn = computed(() => this.assignedStatus() !== null);
  /**
   * The one flattened keyboard series (ticket 04): history keys → assigned
   * rows → action row. Separator and status rows are visual only and never
   * enter the series. With the section on, focusing alone opens the list.
   */
  /** The assigned rows with a project resolved: the host's own resolution
   *  first (the Jira rule mapping — what an apply would set), then the
   *  project of the newest entry that carries the key (null = neither knows
   *  a project), so a pick applies it like the history rows. */
  readonly assignedRowsWithProject = computed(() =>
    this.assignedRows().map((r) => ({
      ...r,
      projectId: r.projectId ?? projectForKey(r.key, this.history()),
    })),
  );
  readonly flatRows = computed(() => {
    const rows: {
      type: "history" | "assigned" | "action";
      key: string;
      projectId: number | null;
    }[] = this.suggestions().map((k) => ({
      type: "history",
      key: k.key,
      projectId: k.projectId,
    }));
    if (this.sectionOn()) {
      rows.push(
        ...this.assignedRowsWithProject().map(
          (r) =>
            ({
              type: "assigned",
              key: r.key,
              projectId: r.projectId,
            }) as const,
        ),
      );
      if (this.actionRow())
        rows.push({ type: "action", key: "", projectId: null });
    }
    return rows;
  });
  readonly showSuggestions = computed(() => {
    if (this.sectionOn()) return this.focused();
    return (
      this.focused() &&
      this.text() !== this.baseline &&
      this.suggestions().length > 0
    );
  });
  /** "more…" — hidden for an empty result; the no-PAT CTA replaces it. */
  readonly actionRow = computed(
    () => this.sectionOn() && this.assignedStatus() !== "empty",
  );
  readonly actionLabel = computed(() =>
    this.assignedStatus() === "nopat" ? "Jira verbinden" : "more…",
  );
  readonly assignedStatusText = computed(() =>
    this.assignedStatus() === "loading"
      ? "Lade…"
      : this.assignedStatus() === "empty"
        ? "Nichts zugewiesen"
        : "Laden fehlgeschlagen",
  );

  /** Focus + select; `autofocus` is ignored on dynamically inserted inputs. */
  focus(): void {
    const el = this.inputRef().nativeElement;
    el.focus();
    el.select();
  }

  /** Close the list without losing the input's focus. */
  closeList(): void {
    this.focused.set(false);
  }

  onInput(e: Event): void {
    this.text.set((e.target as HTMLInputElement).value);
    this.focused.set(true);
    this.activeSuggestion.set(0); // index reset on every query change
  }

  onFocus(): void {
    this.focused.set(true);
    this.baseline = this.text();
    this.inputFocus.emit();
  }

  onBlur(): void {
    this.focused.set(false);
    this.inputBlur.emit();
  }

  onKeydown(e: KeyboardEvent): void {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!this.showSuggestions()) return;
      e.preventDefault();
      const n = this.flatRows().length;
      if (n === 0) return;
      const d = e.key === "ArrowDown" ? 1 : -1;
      this.activeSuggestion.update((i) => (Math.min(i, n - 1) + d + n) % n);
    } else if (e.key === "Escape") {
      if (this.showSuggestions()) this.closeList();
      else this.escape.emit();
    } else if (e.key === "Enter") {
      const rows = this.flatRows();
      const row = this.showSuggestions()
        ? rows[Math.min(this.activeSuggestion(), rows.length - 1)]
        : null;
      if (row?.type === "action") {
        this.closeList();
        this.actionSelected.emit();
      } else if (row) {
        this.enter.emit({
          key: normalizeJiraKey(row.key) ?? row.key,
          projectId: row.projectId,
        });
      } else {
        this.enter.emit(null);
      }
    }
  }

  onInputClick(e: MouseEvent): void {
    if (this.stopClick()) e.stopPropagation();
  }

  pickAt(i: number, k: KeySuggestion): void {
    this.activeSuggestion.set(i);
    this.closeList();
    this.pick.emit({
      key: normalizeJiraKey(k.key) ?? k.key,
      projectId: k.projectId,
    });
  }

  pickAssigned(
    a: number,
    r: AssignedSuggestion & { projectId: number | null },
  ): void {
    this.activeSuggestion.set(this.suggestions().length + a);
    this.closeList();
    this.pick.emit({
      key: normalizeJiraKey(r.key) ?? r.key,
      projectId: r.projectId,
    });
  }

  pickAction(): void {
    this.closeList();
    this.actionSelected.emit();
  }
}
