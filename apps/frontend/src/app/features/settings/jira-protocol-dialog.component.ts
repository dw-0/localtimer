import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideArrowDown,
  lucideArrowUp,
  lucideCheck,
  lucideChevronLeft,
  lucideChevronRight,
  lucideCopy,
} from "@ng-icons/lucide";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import {
  ProtocolEvent,
  ProtocolLogService,
} from "../../../data/protocol-log.service";

/**
 * German display labels for the event catalog (ticket 02): the 12 `jira_*`
 * backend commands plus the 4 local frontend kinds. Unknown kinds fall
 * back to the raw kind string, so a future event still shows up.
 */
export const EVENT_LABELS: Readonly<Record<string, string>> = {
  // Rust — jira_* commands
  "pat.save": "PAT gespeichert",
  "pat.delete": "PAT gelöscht",
  "pat.status": "PAT-Status abgefragt",
  "connection.test": "Verbindung getestet",
  "issue.validate": "Issue-Key validiert",
  "issues.search": "Issues gesucht",
  "fields.list": "Felder abgerufen",
  "fields.discover": "Felder ermittelt",
  "worklog.add": "Worklog hinzufügen",
  "worklog.update": "Worklog aktualisiert",
  "worklog.delete": "Worklog gelöscht",
  "avatar.get": "Avatar geladen",
  // Frontend — local events
  "entry.link_key": "Jira-Key verknüpft",
  "entry.unlink_key": "Jira-Key entfernt",
  "sync.run": "Sync-Lauf",
  "ticket.open_browser": "Ticket im Browser geöffnet",
};

/** Human-readable German label; raw kind as fallback for unknown events. */
export function eventLabel(kind: string): string {
  return EVENT_LABELS[kind] ?? kind;
}

/** The sortable columns (ticket 05); the default sort is `ts` DESC. Every
 *  column has a fixed, sensible minimum width — the table's min-width is the
 *  sum, so a narrower dialog scrolls horizontally instead of squeezing any
 *  column. The leading copy column (w-10) is not part of COLUMNS. */
type SortColumn =
  | "ts"
  | "event"
  | "key"
  | "entryId"
  | "result"
  | "error"
  | "detail";

type SortDirection = "asc" | "desc";

const COLUMNS: readonly { col: SortColumn; label: string; width: string }[] = [
  { col: "ts", label: "Zeit", width: "w-44" },
  { col: "event", label: "Event", width: "w-56" },
  { col: "key", label: "Key", width: "w-28" },
  { col: "entryId", label: "Entry", width: "w-16" },
  { col: "result", label: "Ergebnis", width: "w-44" },
  { col: "error", label: "Fehler", width: "w-64" },
  { col: "detail", label: "Detail", width: "w-72" },
];

/** Page-size options; "all" renders every filtered event (the log file is
 *  capped at 5 MB anyway). */
const PAGE_SIZES = [100, 500, 1000, 10000] as const;
type PageSize = (typeof PAGE_SIZES)[number] | "all";

/** Device-local rendering of the UTC `ts`: date + time with seconds
 *  (templates cannot call `new Date`, so the component exposes this). */
function tsLabel(ts: string): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  // "dd.mm.yyyy hh:mm:ss" — fixed shape so values line up.
  return `${d.toLocaleDateString("de-DE")} ${d.toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })}`;
}

/** "OK" or "Fehler" plus the error kind, as specified (ticket 05). */
function resultLabel(event: ProtocolEvent): string {
  if (event.result !== "error") return "OK";
  return event.error ? `Fehler (${event.error.kind})` : "Fehler";
}

/** The displayed string of one event per column — filter and sort both run
 *  over these, so what the user sees is what the user filters. */
function columnValue(event: ProtocolEvent, col: SortColumn): string {
  switch (col) {
    case "ts":
      return tsLabel(event.ts);
    case "event":
      return eventLabel(event.event);
    case "key":
      return event.key ?? "";
    case "entryId":
      return event.entryId ?? "";
    case "result":
      // The DISPLAYED label ("Fehler (network)", not just "Fehler") — the
      // filter must match what the user sees in the cell.
      return resultLabel(event);
    case "error":
      return event.error ? (event.error.message ?? event.error.kind) : "";
    case "detail":
      return event.detail ?? "";
  }
}

/**
 * The "Jira-Protokoll" dialog (ticket 09): a read-only table of the local
 * `jira-protocol.log`, modeled on the Tickets dialog. Static read on open,
 * client-side pipeline filter → sort → pagination, German event labels,
 * default sort Zeit descending, page size 100. No row interactions and no
 * PAT concept — the log is local and works without a Jira connection.
 */
@Component({
  selector: "app-jira-protocol-dialog",
  host: { class: "min-w-0" },
  providers: [
    provideIcons({
      lucideArrowDown,
      lucideArrowUp,
      lucideCheck,
      lucideChevronLeft,
      lucideChevronRight,
      lucideCopy,
    }),
  ],
  imports: [
    NgIcon,
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
  ],
  templateUrl: "./jira-protocol-dialog.component.html",
})
export class JiraProtocolDialog {
  private readonly ref = inject(BrnDialogRef<null>);
  private readonly log = inject(ProtocolLogService);

  /** The loaded events (oldest first, as the writer appends). */
  readonly events = signal<ProtocolEvent[]>([]);
  /** Set when the read itself threw (the service degrades to [] otherwise). */
  readonly error = signal<string | null>(null);
  /** Local read is instant — no visible spinner, but the signal exists. */
  readonly busy = signal(false);

  /** Case-insensitive live filter over all displayed columns. */
  readonly query = signal("");
  readonly sortColumn = signal<SortColumn>("ts");
  readonly sortDirection = signal<SortDirection>("desc");

  readonly page = signal(1);
  readonly pageSize = signal<PageSize>(100);
  readonly pageSizes = PAGE_SIZES;

  readonly columns = COLUMNS;

  /** Device-local `ts` label (templates cannot call `new Date`). */
  tsLabel(ts: string): string {
    return tsLabel(ts);
  }

  /** German label for an event kind (templates cannot call free functions). */
  eventLabel(kind: string): string {
    return eventLabel(kind);
  }

  resultLabel(event: ProtocolEvent): string {
    return resultLabel(event);
  }

  /** Filter first, then sort — pagination slices on top of this. */
  private readonly filteredSorted = computed(() => {
    const q = this.query().trim().toLowerCase();
    let list = this.events();
    if (q !== "") {
      list = list.filter((event) =>
        COLUMNS.some(({ col }) =>
          columnValue(event, col).toLowerCase().includes(q),
        ),
      );
    }
    const dir = this.sortDirection() === "asc" ? 1 : -1;
    const col = this.sortColumn();
    // `ts` sorts by the raw ISO timestamp (a locale-formatted string would
    // not compare chronologically); the other columns by their displayed
    // text. The raw ts is also the stable tie-break.
    const value = (event: ProtocolEvent) =>
      col === "ts" ? event.ts : columnValue(event, col);
    return [...list].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (va !== vb) return va < vb ? -dir : dir;
      return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0;
    });
  });

  /** Total of the filtered set — what the footer counts over. */
  readonly total = computed(() => this.filteredSorted().length);

  /** The clamped current page (a shrinking filter set can overshoot). */
  private readonly currentPage = computed(() => {
    const size = this.pageSize();
    if (size === "all") return 1;
    const pages = Math.max(1, Math.ceil(this.total() / size));
    return Math.min(Math.max(1, this.page()), pages);
  });

  /** The visible rows: the current page slice of the filtered+sorted set. */
  readonly rows = computed(() => {
    const list = this.filteredSorted();
    const size = this.pageSize();
    if (size === "all") return list;
    const start = (this.currentPage() - 1) * size;
    return list.slice(start, start + size);
  });

  readonly hasPrev = computed(() => this.currentPage() > 1);
  readonly hasNext = computed(() => {
    const size = this.pageSize();
    return size !== "all" && this.currentPage() < this.totalPageCount();
  });

  private totalPageCount(): number {
    const size = this.pageSize();
    if (size === "all") return 1;
    return Math.max(1, Math.ceil(this.total() / size));
  }

  /** "Zeige 1–100 von N Events" — actual range + total of the filtered set. */
  readonly rangeLabel = computed(() => {
    const n = this.total();
    if (n === 0) return "Keine Events";
    const size = this.pageSize();
    if (size === "all") return `Zeige 1–${n} von ${n} Events`;
    const start = (this.currentPage() - 1) * size + 1;
    const end = Math.min(n, start + size - 1);
    return `Zeige ${start}–${end} von ${n} Events`;
  });

  /** The select's current value ("all" for the "Alle" option). */
  readonly pageSizeValue = computed(() =>
    this.pageSize() === "all" ? "all" : String(this.pageSize()),
  );

  constructor() {
    this.load();
  }

  /** (Re)loads the current log file (static read per open). */
  load(): void {
    this.busy.set(true);
    this.error.set(null);
    this.log
      .read()
      .then((events) => {
        this.events.set(events);
        this.busy.set(false);
      })
      .catch((err: unknown) => {
        // The service degrades to [] on missing file / failed invoke, so a
        // rejection here is rare — but it must stay visible (retry pattern).
        console.error("protocol log read failed:", err);
        this.error.set(
          err instanceof Error ? err.message : String(err),
        );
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

  /** Filter change resets to page 1 (the visible range shifts anyway). */
  onQueryInput(value: string): void {
    this.query.set(value);
    this.page.set(1);
  }

  onPageSizeChange(value: string): void {
    this.pageSize.set(value === "all" ? "all" : (Number(value) as PageSize));
    this.page.set(1);
  }

  prevPage(): void {
    if (this.hasPrev()) this.page.set(this.currentPage() - 1);
  }

  nextPage(): void {
    if (this.hasNext()) this.page.set(this.currentPage() + 1);
  }

  onClose(): void {
    this.ref.close(null);
  }

  /** Index of the row whose copy button just flashed a check (null = none). */
  readonly copiedIndex = signal<number | null>(null);

  /**
   * Copy one row as a single clean line ("Zeit | Event | Key | … | Detail")
   * so it can be pasted anywhere. Native selection across table cells always
   * chunks into per-cell lines, hence the explicit button.
   */
  copyRow(row: ProtocolEvent, index: number): void {
    const error = row.error ? (row.error.message ?? row.error.kind) : "—";
    const text = [
      tsLabel(row.ts),
      eventLabel(row.event),
      row.key ?? "—",
      row.entryId ?? "—",
      resultLabel(row),
      error,
      row.detail ?? "—",
    ].join(" | ");
    void this.writeClipboard(text).then((ok) => {
      if (!ok) return;
      this.copiedIndex.set(index);
      setTimeout(() => {
        if (this.copiedIndex() === index) this.copiedIndex.set(null);
      }, 1500);
    });
  }

  /** Clipboard API with an execCommand fallback for non-secure contexts. */
  private async writeClipboard(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    }
  }
}
