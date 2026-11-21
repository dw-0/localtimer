import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideArrowDown,
  lucideArrowUp,
  lucideRefreshCw,
} from "@ng-icons/lucide";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogService,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import {
  describeJiraLoadError,
  JiraService,
  type SearchIssue,
} from "../../../data/jira.service";
import { AppSettings } from "../settings/app-settings";
import { SettingsDialog } from "../settings/settings-dialog.component";
import { Timer } from "./timer";

/** The sortable columns (ticket 03); the default sort is `updated` DESC. */
type SortColumn =
  "key" | "summary" | "status" | "project" | "issueType" | "updated";

type SortDirection = "asc" | "desc";

const COLUMNS: readonly { col: SortColumn; label: string; width: string }[] = [
  { col: "project", label: "Project", width: "w-28" },
  { col: "key", label: "Key", width: "w-32" },
  { col: "issueType", label: "Type", width: "w-36" },
  { col: "status", label: "Status", width: "w-[120px]" },
  { col: "summary", label: "Summary", width: "" },
  { col: "updated", label: "Updated", width: "w-36" },
];

/** The displayed string of one issue per column — filter and sort both run
 *  over these, so what the user sees is what the user filters. */
function columnValue(issue: SearchIssue, col: SortColumn): string {
  switch (col) {
    case "key":
      return issue.key;
    case "summary":
      return issue.summary ?? "";
    case "status":
      return issue.status ?? "";
    case "project":
      return issue.projectName ?? issue.projectKey ?? "";
    case "issueType":
      return issue.issueType ?? "";
    case "updated":
      return updatedLabel(issue);
  }
}

/** Device-local rendering of the `updated` timestamp (templates cannot
 *  call `new Date`, so the component exposes this). */
function updatedLabel(issue: SearchIssue): string {
  if (!issue.updated) return "";
  const d = new Date(issue.updated);
  // "dd.mm.yyyy hh:mm" — fixed shape so values line up; seconds dropped.
  return `${d.toLocaleDateString("de-DE")} ${d.toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

/**
 * The "more…" dialog (ticket 03): all issues assigned to the connected
 * user. Fresh load on open (every page via the shared
 * `refreshAssignedIssues` writer), client-side live filter over all
 * columns, per-column header sorting (toggle ASC/DESC, default
 * `updated` DESC), inline error banner with retry, empty state for
 * `total: 0`, and a "Jira verbinden" CTA when no PAT is connected.
 *
 * Row pick: the key rides onto the run and the timer starts — or, while a
 * run is active, only the key is set on the running entry (`setJiraKey`,
 * no restart — consistent with the header suggestion pick).
 */
@Component({
  selector: "app-jira-assigned-dialog",
  host: { class: "min-w-0" },
  providers: [
    provideIcons({ lucideArrowDown, lucideArrowUp, lucideRefreshCw }),
  ],
  imports: [
    NgIcon,
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
  ],
  templateUrl: "./jira-assigned-dialog.component.html",
})
export class JiraAssignedDialog {
  private readonly ref = inject(BrnDialogRef<null>);
  private readonly jira = inject(JiraService);
  private readonly settings = inject(AppSettings);
  private readonly timer = inject(Timer);
  private readonly dialog = inject(HlmDialogService);

  /** No PAT in the Keychain → the list is replaced by the connect CTA. */
  readonly noPat = signal(false);
  readonly busy = signal(false);
  /** Token-free `JiraError.message` of the failed load. */
  readonly error = signal<string | null>(null);
  /** The freshly fetched issues (live fields, as returned by Jira). */
  readonly issues = signal<SearchIssue[]>([]);
  /** Case-insensitive live filter over all displayed columns. */
  readonly query = signal("");
  readonly sortColumn = signal<SortColumn>("updated");
  readonly sortDirection = signal<SortDirection>("desc");

  /** Shared cursor-following tooltip (one floating element, above the cursor). */
  readonly tooltipText = signal("");
  readonly tooltipVisible = signal(false);
  readonly tooltipX = signal(0);
  readonly tooltipY = signal(0);

  readonly columns = COLUMNS;

  /** Device-local `updated` label (templates cannot call `new Date`). */
  updatedLabel(issue: SearchIssue): string {
    return updatedLabel(issue);
  }

  /** The visible rows: filter first, then sort. */
  readonly rows = computed(() => {
    const q = this.query().trim().toLowerCase();
    let list = this.issues();
    if (q !== "") {
      list = list.filter((issue) =>
        COLUMNS.some(({ col }) =>
          columnValue(issue, col).toLowerCase().includes(q),
        ),
      );
    }
    const dir = this.sortDirection() === "asc" ? 1 : -1;
    const col = this.sortColumn();
    // `updated` sorts by the raw ISO timestamp (a locale-formatted string
    // would not compare chronologically); the other columns by their
    // displayed text.
    const value = (issue: SearchIssue) =>
      col === "updated" ? (issue.updated ?? "") : columnValue(issue, col);
    return [...list].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      // a stable tie-break on the key keeps re-renders in place
      if (va !== vb) return va < vb ? -dir : dir;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
  });

  constructor() {
    // Fresh load on open: PAT status first — without a PAT there is
    // nothing to fetch and the dialog offers the connect CTA instead.
    void this.jira
      .patStatus()
      .then((s) => {
        this.noPat.set(!s.connected);
        if (s.connected) this.load();
      })
      .catch(() => this.noPat.set(true));
  }

  /** (Re)loads every page of the assigned search (shared writer). */
  load(): void {
    this.busy.set(true);
    this.error.set(null);
    void this.jira
      .refreshAssignedIssues(this.settings.jiraBase())
      .then((issues) => {
        this.issues.set(issues);
        this.busy.set(false);
      })
      .catch((err: unknown) => {
        // Raw rejection in the banner + console — e.g. a stale binary
        // rejects with "Command jira_search_issues not found", which is
        // not a JiraError and must be visible for debugging.
        console.error("assigned issues load failed:", err);
        this.error.set(describeJiraLoadError(err));
        this.busy.set(false);
      });
  }

  /** Header click: switch to the column (default ASC) or toggle direction. */
  toggleSort(col: SortColumn): void {
    if (this.sortColumn() === col) {
      this.sortDirection.update((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      this.sortColumn.set(col);
      this.sortDirection.set("asc");
    }
  }

  onQueryInput(value: string): void {
    this.query.set(value);
  }

  /**
   * Picked row: the key rides onto the run. Idle → start; running → the
   * key is applied to the running entry, no restart (a stop-and-restart
   * would lose the running time). Either way the dialog closes.
   */
  pick(issue: SearchIssue): void {
    this.timer.setJiraKey(issue.key);
    if (!this.timer.running()) void this.timer.start();
    this.ref.close(null);
  }

  /** No PAT: close this dialog and open the Jira settings. */
  openSettings(): void {
    this.ref.close(null);
    this.dialog.open(SettingsDialog, {
      contentClass: "sm:w-[32.5rem] sm:max-w-[32.5rem]",
    });
  }

  onClose(): void {
    this.ref.close(null);
  }

  /** Show + place the tooltip just above the cursor. */
  showTooltip(event: MouseEvent, text: string | null): void {
    this.tooltipText.set(text ?? "");
    this.placeTooltip(event);
    this.tooltipVisible.set(true);
  }

  /** Keep the tooltip glued to the cursor as it moves. */
  moveTooltip(event: MouseEvent): void {
    this.placeTooltip(event);
  }

  hideTooltip(): void {
    this.tooltipVisible.set(false);
  }

  private placeTooltip(event: MouseEvent): void {
    this.tooltipX.set(event.clientX);
    // Element uses translateY(-100%) -> its bottom sits 8px above the cursor.
    this.tooltipY.set(event.clientY - 8);
  }
}
