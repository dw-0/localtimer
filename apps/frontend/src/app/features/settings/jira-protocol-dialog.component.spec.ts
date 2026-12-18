import { TestBed } from "@angular/core/testing";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import {
  ProtocolEvent,
  ProtocolLogService,
} from "../../../data/protocol-log.service";
import {
  EVENT_LABELS,
  JiraProtocolDialog,
  eventLabel,
} from "./jira-protocol-dialog.component";

const flush = () => new Promise((r) => setTimeout(r, 0));

/** All 16 catalog kinds (ticket 02): 12 backend commands + 4 local. */
const CATALOG_KINDS = [
  "pat.save",
  "pat.delete",
  "pat.status",
  "connection.test",
  "issue.validate",
  "issues.search",
  "fields.list",
  "fields.discover",
  "worklog.add",
  "worklog.update",
  "worklog.delete",
  "avatar.get",
  "entry.link_key",
  "entry.unlink_key",
  "sync.run",
  "ticket.open_browser",
];

function event(over: Partial<ProtocolEvent> = {}): ProtocolEvent {
  return {
    ts: "2026-01-05T08:00:00.000Z",
    event: "worklog.add",
    key: "TPROJ-1",
    entryId: "42",
    result: "ok",
    error: null,
    detail: null,
    ...over,
  };
}

async function host(
  opts: {
    events?: ProtocolEvent[];
    readReject?: unknown;
  } = {},
) {
  const close = jest.fn();
  const read = jest.fn<() => Promise<ProtocolEvent[]>>();
  if (opts.readReject !== undefined) {
    read.mockImplementation(() =>
      Promise.reject(opts.readReject as unknown),
    );
  } else {
    read.mockImplementation(() => Promise.resolve(opts.events ?? []));
  }
  TestBed.configureTestingModule({
    imports: [JiraProtocolDialog],
    providers: [
      { provide: BrnDialogRef, useValue: { close } },
      { provide: ProtocolLogService, useValue: { read } },
    ],
  });
  const fixture = TestBed.createComponent(JiraProtocolDialog);
  fixture.detectChanges();
  // The constructor's load() resolves asynchronously — let it land before
  // the caller asserts on rendered rows.
  await flush();
  fixture.detectChanges();
  return {
    fixture,
    el: fixture.nativeElement as HTMLElement,
    close,
    read,
  };
}

/** N events with distinct timestamps, oldest first (as the writer appends). */
function many(n: number): ProtocolEvent[] {
  return Array.from({ length: n }, (_, i) =>
    event({
      ts: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      event: i % 2 === 0 ? "worklog.add" : "sync.run",
      key: i % 3 === 0 ? "TPROJ-1" : null,
    }),
  );
}

const rowsIn = (el: HTMLElement) =>
  [...el.querySelectorAll("tbody tr")] as HTMLTableRowElement[];

const cellsOf = (tr: HTMLTableRowElement) =>
  [...tr.querySelectorAll("td")].map((td) => td.textContent?.trim() ?? "");

function queryInput(el: HTMLElement): HTMLInputElement {
  const i = el.querySelector<HTMLInputElement>('input[aria-label="Filter Protokoll"]');
  if (!i) throw new Error("filter input not found");
  return i;
}

function pageSizeSelect(el: HTMLElement): HTMLSelectElement {
  const s = el.querySelector<HTMLSelectElement>('select[aria-label="Seitengröße"]');
  if (!s) throw new Error("page-size select not found");
  return s;
}

function headerButton(el: HTMLElement, label: string): HTMLButtonElement {
  const b = [...el.querySelectorAll("th button")].find(
    (btn) => btn.textContent?.trim() === label,
  );
  if (!b) throw new Error(`header button "${label}" not found`);
  return b;
}

async function setQuery(el: HTMLElement, fixture: { detectChanges(): void }, value: string) {
  const input = queryInput(el);
  input.value = value;
  input.dispatchEvent(new Event("input"));
  await flush();
  fixture.detectChanges();
}

async function setPageSize(
  el: HTMLElement,
  fixture: { detectChanges(): void },
  value: string,
) {
  const select = pageSizeSelect(el);
  select.value = value;
  select.dispatchEvent(new Event("change"));
  await flush();
  fixture.detectChanges();
}

describe("JiraProtocolDialog", () => {
  describe("event labels", () => {
    it("maps all 16 catalog kinds to German labels (no raw fallback)", () => {
      expect(Object.keys(EVENT_LABELS).sort()).toEqual(
        [...CATALOG_KINDS].sort(),
      );
      for (const kind of CATALOG_KINDS) {
        expect(eventLabel(kind)).not.toBe(kind);
        expect(eventLabel(kind)).toMatch(/[äöüß]|[A-Za-z]/);
      }
      // The spec's named labels, verbatim.
      expect(eventLabel("worklog.add")).toBe("Worklog hinzufügen");
      expect(eventLabel("entry.link_key")).toBe("Jira-Key verknüpft");
      expect(eventLabel("pat.save")).toBe("PAT gespeichert");
      expect(eventLabel("sync.run")).toBe("Sync-Lauf");
      expect(eventLabel("ticket.open_browser")).toBe(
        "Ticket im Browser geöffnet",
      );
    });

    it("falls back to the raw kind for unknown events", () => {
      expect(eventLabel("some.new_kind")).toBe("some.new_kind");
    });

    it("renders the German label in the Event column", async () => {
      const { el } = await host({
        events: [event({ event: "entry.unlink_key", key: null })],
      });
      expect(rowsIn(el)[0].cells[2].textContent?.trim()).toBe(
        "Jira-Key entfernt",
      );
    });
  });

  describe("load + states", () => {
    it("shows the empty state when the log holds no events", async () => {
      const { el, read } = await host();
      expect(read).toHaveBeenCalled();
      expect(el.textContent).toContain(
        "Noch keine Jira-Aktionen protokolliert",
      );
    });

    it("shows an error banner with retry when the read throws", async () => {
      const { el, fixture, read } = await host({
        readReject: new Error("disk on fire"),
      });
      await flush();
      fixture.detectChanges();
      const banner = el.querySelector('[role="alert"]');
      expect(banner).toBeTruthy();
      expect(banner?.textContent).toContain("disk on fire");
      const retry = [...el.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Erneut versuchen"),
      );
      expect(retry).toBeTruthy();

      read.mockResolvedValue([event()]);
      retry!.click();
      await flush();
      fixture.detectChanges();
      expect(read).toHaveBeenCalledTimes(2);
      expect(el.querySelector('[role="alert"]')).toBeNull();
      expect(rowsIn(el)).toHaveLength(1);
    });
  });

  describe("filter / sort / pagination pipeline", () => {
    it("defaults to Zeit descending and page size 100", async () => {
      const { el } = await host({ events: many(150) });
      const rows = rowsIn(el);
      expect(rows).toHaveLength(100);
      // Newest first: the ts of the first row is the latest timestamp
      // (many()'s last event, i = 149).
      const firstTs = cellsOf(rows[0])[1];
      const d = new Date(Date.UTC(2026, 0, 1, 0, 0, 149));
      expect(firstTs).toContain(d.toLocaleDateString("de-DE"));
      expect(firstTs).toContain(
        d.toLocaleTimeString("de-DE", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }),
      );
      expect(el.textContent).toContain("Zeige 1–100 von 150 Events");
      // aria-sort marks the default column as descending
      const ths = [...el.querySelectorAll("th")];
      expect(ths[1].getAttribute("aria-sort")).toBe("descending");
      expect(ths[2].getAttribute("aria-sort")).toBe("none");
    });

    it("filters case-insensitively across all columns and resets to page 1", async () => {
      const { el, fixture } = await host({ events: many(150) });
      // Go to page 2 first so the reset is observable.
      const next = [...el.querySelectorAll("button")].find((b) =>
        b.textContent?.trim().endsWith("Vor"),
      )!;
      next.click();
      await flush();
      fixture.detectChanges();
      expect(el.textContent).toContain("Zeige 101–150 von 150 Events");

      await setQuery(el, fixture, "SYNC");
      // Only sync.run events match (75 of 150), page resets to 1.
      expect(el.textContent).toContain("Zeige 1–75 von 75 Events");
      expect(rowsIn(el)).toHaveLength(75);
      for (const tr of rowsIn(el)) {
        expect(cellsOf(tr)[2]).toBe("Sync-Lauf");
      }
    });

    it("filters by the displayed result label, including the error kind", async () => {
      const { el, fixture } = await host({
        events: [
          event({
            result: "error",
            error: { kind: "network", message: "No connection" },
          }),
          event({ ts: "2026-01-05T08:00:01.000Z" }),
        ],
      });
      // The cell shows "Fehler (network)"; the message does not contain the
      // kind, so only the result column can match "network".
      await setQuery(el, fixture, "network");
      const rows = rowsIn(el);
      expect(rows).toHaveLength(1);
      expect(cellsOf(rows[0])[5]).toBe("Fehler (network)");
    });

    it("shows the no-matches state for a filter without hits", async () => {
      const { el, fixture } = await host({ events: many(10) });
      await setQuery(el, fixture, "zzzz");
      expect(el.textContent).toContain('Keine Treffer für "zzzz"');
    });

    it("sorts by a clicked column and toggles direction", async () => {
      const { el, fixture } = await host({
        events: [
          event({ ts: "2026-01-01T00:00:01.000Z", key: "B-2" }),
          event({ ts: "2026-01-01T00:00:03.000Z", key: "A-1" }),
          event({ ts: "2026-01-01T00:00:02.000Z", key: "C-3" }),
        ],
      });
      // Default: Zeit desc → A-1, C-3, B-2
      expect(rowsIn(el).map((tr) => cellsOf(tr)[3])).toEqual([
        "A-1",
        "C-3",
        "B-2",
      ]);

      headerButton(el, "Key").click();
      await flush();
      fixture.detectChanges();
      // New column defaults to ASC.
      expect(rowsIn(el).map((tr) => cellsOf(tr)[3])).toEqual([
        "A-1",
        "B-2",
        "C-3",
      ]);
      expect(
        [...el.querySelectorAll("th")].find(
          (th) => th.textContent?.includes("Key"),
        )?.getAttribute("aria-sort"),
      ).toBe("ascending");

      headerButton(el, "Key").click();
      await flush();
      fixture.detectChanges();
      // Same column toggles to DESC.
      expect(rowsIn(el).map((tr) => cellsOf(tr)[3])).toEqual([
        "C-3",
        "B-2",
        "A-1",
      ]);
    });

    it("paginates with Zurück/Vor and honors the page-size select", async () => {
      const { el, fixture } = await host({ events: many(150) });
      const btn = (label: string) =>
        [...el.querySelectorAll("button")].find((b) =>
          b.textContent?.trim() === label,
        )!;

      expect((btn("Zurück") as HTMLButtonElement).disabled).toBe(true);
      btn("Vor").click();
      await flush();
      fixture.detectChanges();
      expect(el.textContent).toContain("Zeige 101–150 von 150 Events");
      expect((btn("Zurück") as HTMLButtonElement).disabled).toBe(false);
      expect((btn("Vor") as HTMLButtonElement).disabled).toBe(true);

      btn("Zurück").click();
      await flush();
      fixture.detectChanges();
      expect(el.textContent).toContain("Zeige 1–100 von 150 Events");

      // Page size 500 → single page with all 150 rows.
      await setPageSize(el, fixture, "500");
      expect(rowsIn(el)).toHaveLength(150);
      expect(el.textContent).toContain("Zeige 1–150 von 150 Events");
    });

    it("renders everything with the 'Alle' page size", async () => {
      const { el, fixture } = await host({ events: many(250) });
      expect(rowsIn(el)).toHaveLength(100);
      await setPageSize(el, fixture, "all");
      expect(rowsIn(el)).toHaveLength(250);
      expect(el.textContent).toContain("Zeige 1–250 von 250 Events");
      const next = [...el.querySelectorAll("button")].find((b) =>
        b.textContent?.trim().endsWith("Vor"),
      )! as HTMLButtonElement;
      expect(next.disabled).toBe(true);
    });

    it("changing the filter resets the page even without re-sorting", async () => {
      const { el, fixture } = await host({ events: many(150) });
      // Jump to page 2, then filter down to a small set.
      [...el.querySelectorAll("button")]
        .find((b) => b.textContent?.trim().endsWith("Vor"))!
        .click();
      await flush();
      fixture.detectChanges();
      await setQuery(el, fixture, "TPROJ-1");
      expect(el.textContent).toContain("Zeige 1–");
      // 50 of the 150 events carry TPROJ-1 (i % 3 === 0) — all on page 1.
      expect(rowsIn(el).length).toBeLessThanOrEqual(100);
      expect(el.textContent).toContain("von 50 Events");
    });
  });

  describe("Zeit column", () => {
    it("renders the local time (date + time with seconds) from a UTC ts", async () => {
      const { el } = await host({
        events: [event({ ts: "2026-01-05T08:00:00.000Z" })],
      });
      const d = new Date("2026-01-05T08:00:00.000Z");
      const expected = `${d.toLocaleDateString("de-DE")} ${d.toLocaleTimeString(
        "de-DE",
        { hour: "2-digit", minute: "2-digit", second: "2-digit" },
      )}`;
      expect(cellsOf(rowsIn(el)[0])[1]).toBe(expected);
      // The raw UTC string never leaks into the cell.
      expect(cellsOf(rowsIn(el)[0])[1]).not.toContain("Z");
    });
  });

  describe("read-only + result/error/detail columns", () => {
    it("shows OK / Fehler (+ kind), the sanitized error, and detail or —", async () => {
      const { el } = await host({
        events: [
          event({ result: "ok" }),
          event({
            ts: "2026-01-05T08:00:01.000Z",
            result: "error",
            error: { kind: "network", message: "Keine Verbindung" },
            detail: "3s",
          }),
          event({
            ts: "2026-01-05T08:00:02.000Z",
            result: "error",
            error: { kind: "auth", message: null },
            key: null,
            entryId: null,
          }),
        ],
      });
      const rows = rowsIn(el);
      // Zeit desc → the 08:00:02 event is first.
      expect(cellsOf(rows[0])).toEqual([
        "",
        expect.any(String),
        "Worklog hinzufügen",
        "—",
        "—",
        "Fehler (auth)",
        "auth",
        "—",
      ]);
      expect(cellsOf(rows[1])).toEqual([
        "",
        expect.any(String),
        "Worklog hinzufügen",
        "TPROJ-1",
        "42",
        "Fehler (network)",
        "Keine Verbindung",
        "3s",
      ]);
      expect(cellsOf(rows[2])[5]).toBe("OK");
    });

    it("has no row click handlers (read-only table)", async () => {
      const { el, close } = await host({ events: [event()] });
      rowsIn(el)[0].click();
      expect(close).not.toHaveBeenCalled();
      expect(el.querySelector("tbody a")).toBeNull();
    });

    it("copies a row as one clean pipe-separated line", async () => {
      const writeText = jest
        .fn<(text: string) => Promise<void>>()
        .mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
      });
      const { el } = await host({
        events: [event({ detail: "5 logged, 1 failed" })],
      });
      const btn = el.querySelector<HTMLButtonElement>(
        'button[aria-label^="Zeile kopieren"]',
      );
      expect(btn).not.toBeNull();
      btn!.click();
      await flush();
      expect(writeText).toHaveBeenCalledTimes(1);
      const text = writeText.mock.calls[0][0];
      expect(text.split(" | ")).toHaveLength(7);
      expect(text).toContain("Worklog hinzufügen");
      expect(text).toContain("TPROJ-1");
      expect(text).toContain("5 logged, 1 failed");
      expect(text.split("\n")).toHaveLength(1);
    });
  });
});
