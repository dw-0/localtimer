// Tag report: the week's entries as a ticket × day matrix, filtered by a
// user-chosen tag selection. Opened from the week view's toolbar.
import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideChevronDown,
  lucideChevronRight,
  lucideClock,
  lucideExternalLink,
  lucideHash,
  lucideTable,
} from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmCheckbox } from "@spartan-ng/helm/checkbox";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import {
  HlmEmpty,
  HlmEmptyContent,
  HlmEmptyDescription,
  HlmEmptyTitle,
} from "@spartan-ng/helm/empty";
import {
  HlmNativeSelect,
  HlmNativeSelectOption,
} from "@spartan-ng/helm/native-select";
import { emitLocalProtocolEvent } from "../../../data/protocol-log.service";
import { TimeStore } from "../../../data/time-store";
import { dayOf, durationHms } from "../../core/time";
import { safeRun } from "../../shared/errors";
import { AppSettings } from "../settings/app-settings";
import { tagReport } from "./tag-report";
import { isWeekendDay, isoWeekOf, weekDays } from "./timeline";

/** What the opener passes: the selected day anchors the reported week. */
export interface TagReportContext {
  anchorDay?: string;
}

@Component({
  selector: "app-tag-report-dialog",
  // Same min-w-0 guard as the other dialogs: hlm-dialog-content is a grid
  // container and the host must not keep its min-content width.
  host: { class: "min-w-0" },
  providers: [
    provideIcons({
      lucideTable,
      lucideChevronDown,
      lucideChevronRight,
      lucideExternalLink,
      lucideClock,
      lucideHash,
    }),
  ],
  imports: [
    NgIcon,
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmEmpty,
    HlmEmptyContent,
    HlmEmptyTitle,
    HlmEmptyDescription,
    HlmNativeSelect,
    HlmNativeSelectOption,
    HlmCheckbox,
  ],
  templateUrl: "./tag-report-dialog.component.html",
})
export class TagReportDialog {
  private readonly ref = inject(BrnDialogRef<void>);
  readonly ctx = injectBrnDialogContext<TagReportContext>();
  readonly store = inject(TimeStore);
  private readonly settings = inject(AppSettings);

  readonly isWeekend = isWeekendDay;
  readonly anchorDay = this.ctx?.anchorDay ?? dayOf(new Date());
  /** The Mon–Sun week reported on. */
  readonly week = weekDays(this.anchorDay);
  /** Weekend columns are hidden by default; the checkbox reveals them. */
  readonly showWeekends = signal(false);
  /** The reported day columns: Mon–Fri, or Mon–Sun when weekends show. */
  readonly days = computed(() =>
    this.showWeekends() ? this.week : this.week.slice(0, 5),
  );
  /** Compact day headings: "Mon 14" — the full label wraps in narrow columns. */
  readonly dayHeadings = computed(() =>
    this.days().map((d) => {
      const [yy, mm, dd] = d.split("-").map(Number);
      const label = new Date(yy, mm - 1, dd).toLocaleDateString("en-US", {
        weekday: "short",
      });
      return `${label} ${dd}`;
    }),
  );

  readonly rangeLabel = (() => {
    const fmtDay = (d: string) => {
      const [y, m, dd] = d.split("-").map(Number);
      return new Date(y, m - 1, dd).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      });
    };
    const [y] = this.week[6].split("-").map(Number);
    return `${fmtDay(this.week[0])} – ${fmtDay(this.week[6])}, ${y} · KW ${isoWeekOf(this.week[0])}`;
  })();

  /**
   * Tag filter selection, in click order (the order numbers the chips and
   * orders the table groups). Persisted via `AppSettings`, so it survives
   * dialog opens; an empty selection means "no filter" — the whole week,
   * stated in the footer hint so the table never looks unfiltered by accident.
   */
  readonly selectedTagIds = signal<number[]>(
    this.settings
      .tagReportTags()
      .filter((id) => this.store.tags().some((t) => t.id === id)),
  );

  /** Project scope: null = all projects. Persisted via `AppSettings`. */
  readonly projectId = signal<number | null>(
    this.settings.tagReportProject() > 0
      ? this.settings.tagReportProject()
      : null,
  );

  /** Decimal-hours display toggle: 00:30:00 → "0,5h" instead. Persisted. */
  readonly decimalHours = signal(this.settings.tagReportDecimal());

  /** Switches the display format and persists the choice. */
  setDecimal(on: boolean): void {
    this.decimalHours.set(on);
    this.settings.setTagReportDecimal(on);
  }

  /** Tag groups whose ticket rows are folded away by clicking the header. */
  readonly collapsedTags = signal<ReadonlySet<number>>(
    new Set(this.settings.tagReportCollapsed()),
  );

  isCollapsed(id: number): boolean {
    return this.collapsedTags().has(id);
  }

  toggleGroup(id: number): void {
    const next = new Set(this.collapsedTags());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.collapsedTags.set(next);
    this.settings.setTagReportCollapsed([...next]);
  }

  /** Opens the row's Jira ticket in the system browser, like the ledger's
   *  ticket link. No-op without a configured Jira base URL. */
  openTicket(key: string): void {
    const base = this.settings.jiraBase().trim().replace(/\/+$/, "");
    if (!base) return;
    safeRun("Could not open the Jira ticket", async () => {
      const { open } = await import("@tauri-apps/plugin-shell");
      await open(`${base}/browse/${key}`);
      emitLocalProtocolEvent("ticket.open_browser", { key });
    });
  }

  /** Formats a duration in the active display mode. */
  fmt(sec: number): string {
    if (!this.decimalHours()) return durationHms(sec);
    let s = (sec / 3600).toFixed(2);
    while (s.includes(".") && s.endsWith("0")) s = s.slice(0, -1);
    if (s.endsWith(".")) s = s.slice(0, -1);
    return `${s.replace(".", ",")}h`;
  }

  /**
   * Chips offered above the table: every tag without a project scope, only
   * the tags that appear on entries of the selected project with one.
   */
  readonly availableTags = computed(() => {
    const pid = this.projectId();
    if (pid === null) return this.store.tags();
    const used = new Set(
      this.store
        .entries()
        .filter((e) => e.projectId === pid)
        .flatMap((e) => e.tagIds),
    );
    return this.store.tags().filter((t) => used.has(t.id));
  });

  isSelected(id: number): boolean {
    return this.selectedTagIds().includes(id);
  }

  /** 1-based position of a selected tag in the click order; null when off. */
  selectedNumber(id: number): number | null {
    const idx = this.selectedTagIds().indexOf(id);
    return idx === -1 ? null : idx + 1;
  }

  /** The project select's option value: "" = all projects. */
  projectValue(id: number | null): string {
    return id === null ? "" : String(id);
  }

  /** Label of a tag id, for the grouped-table headers. */
  tagLabel(id: number): string {
    return this.store.tags().find((t) => t.id === id)?.label ?? "";
  }

  /** Color of a tag id, for the grouped-table headers. */
  tagColor(id: number): string | null {
    return this.store.tags().find((t) => t.id === id)?.color ?? null;
  }

  /** Muted tag-color wash for the group header row; null without a color. */
  tagTint(id: number): string | null {
    const color = this.tagColor(id);
    return color ? color + "1f" : null;
  }

  readonly weekEntries = computed(() => {
    const days = new Set(this.week);
    return this.store.entries().filter((e) => days.has(dayOf(e.startedAt)));
  });

  readonly report = computed(() =>
    tagReport(
      this.weekEntries(),
      this.days(),
      this.selectedTagIds(),
      this.projectId(),
    ),
  );

  /** The week's tags, toggled by the filter chips above the table. */
  readonly tags = this.store.tags;

  toggleTag(id: number): void {
    const sel = this.selectedTagIds();
    this.setSelection(
      sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id],
    );
  }

  clearTags(): void {
    this.setSelection([]);
  }

  onProjectChange(value: string | undefined | null): void {
    this.projectId.set(value ? Number(value) : null);
    this.settings.setTagReportProject(value ? Number(value) : 0);
    // Tags that no longer exist under the new project leave the selection.
    const avail = new Set(this.availableTags().map((t) => t.id));
    const sel = this.selectedTagIds().filter((id) => avail.has(id));
    if (sel.length !== this.selectedTagIds().length) this.setSelection(sel);
  }

  /** Set the selection and persist it for the next dialog open. */
  private setSelection(ids: number[]): void {
    this.selectedTagIds.set(ids);
    this.settings.setTagReportTags(ids);
  }

  /** Footer hint: the filter state in one phrase. */
  filterHint(): string {
    const sel = this.selectedTagIds();
    return sel.length === 0
      ? "no tag filter — showing all entries"
      : `${sel.length} of ${this.availableTags().length} tags`;
  }

  /** Distinct tickets across all groups, for the footer count. */
  readonly ticketCount = computed(() => {
    const keys = new Set<string>();
    for (const g of this.report().groups)
      for (const row of g.rows) keys.add(row.key);
    return keys.size;
  });

  readonly hasRows = computed(() =>
    this.report().groups.some((g) => g.rows.length > 0),
  );

  close(): void {
    this.ref.close();
  }
}
