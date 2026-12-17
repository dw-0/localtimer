import { Component, ViewChild, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../test-utils/node-sqlite-executor";
import { TimeEntry } from "../../data/domain";
import { EXECUTOR } from "../../data/executor";
import { TimeStore } from "../../data/time-store";
import { type KeySuggestion } from "../features/timer/jira-key-suggestions";
import {
  JiraKeySuggestion,
  type AssignedListStatus,
  type AssignedSuggestion,
} from "./jira-key-suggestion.component";

function entry(
  description: string,
  jiraKey: string | null,
  projectId: number | null = null,
): TimeEntry {
  return {
    id: 0,
    description,
    startedAt: "2026-01-01T10:00:00+00:00",
    duration: 60,
    projectId,
    tagIds: [],
    jiraKey,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
  };
}

@Component({
  standalone: true,
  imports: [JiraKeySuggestion],
  template: `
    <app-jira-key-suggestion
      [text]="text()"
      (textChange)="text.set($event)"
      [history]="history()"
      [stopClick]="stopClick()"
      [invalid]="invalid()"
      ariaLabel="Edit Jira key"
      inputClass="w-full"
      [assignedRows]="assignedRows()"
      [assignedStatus]="assignedStatus()"
      [assignedBusy]="assignedBusy()"
      (pick)="picks.push($event)"
      (enter)="enters.push($event)"
      (escape)="onEscape()"
      (inputFocus)="noteFocus()"
      (actionSelected)="noteAction()"
      (inputBlur)="onBlurOut()" />
  `,
})
class Host {
  @ViewChild(JiraKeySuggestion)
  comp?: JiraKeySuggestion;
  readonly text = signal("");
  readonly history = signal<TimeEntry[]>([]);
  readonly stopClick = signal(false);
  readonly invalid = signal(false);
  readonly assignedRows = signal<AssignedSuggestion[]>([]);
  readonly assignedStatus = signal<AssignedListStatus>(null);
  readonly assignedBusy = signal(false);
  picks: KeySuggestion[] = [];
  enters: (KeySuggestion | null)[] = [];
  escapes = 0;
  blurs = 0;
  focusCount = 0;
  actions = 0;
  noteFocus(): void {
    this.focusCount++;
  }
  noteAction(): void {
    this.actions++;
  }
  onEscape(): void {
    this.escapes++;
  }
  onBlurOut(): void {
    this.blurs++;
  }
}

describe("JiraKeySuggestion", () => {
  let fixture: ReturnType<typeof TestBed.createComponent<typeof Host>>;
  let host: Host;
  let root: HTMLElement;
  let input: HTMLInputElement;
  let exec: NodeSqliteExecutor;

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [{ provide: EXECUTOR, useValue: exec }, TimeStore],
    }).compileComponents();
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    host.history.set([
      entry("a", "ABC-1"),
      entry("b", "ABC-2"),
      entry("c", "DEF-9"),
      entry("d", null),
    ]);
    fixture.detectChanges();
    root = fixture.nativeElement as HTMLElement;
    input = root.querySelector("input") as HTMLInputElement;
  });

  const list = () => root.querySelector("ul[role=listbox]");
  const options = () =>
    Array.from(root.querySelectorAll("li[role=option]")) as HTMLElement[];
  const key = (k: string) => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
  };
  const type = (v: string) => {
    input.value = v;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    fixture.detectChanges();
  };

  it("does not open the list on focus when the text is unchanged", () => {
    host.text.set("ABC-1");
    fixture.detectChanges();
    input.dispatchEvent(new Event("focus"));
    fixture.detectChanges();
    expect(list()).toBeNull();
  });

  it("opens the list with unique matching keys, most recent first", () => {
    input.dispatchEvent(new Event("focus"));
    type("ABC");
    expect(options().map((o) => o.textContent?.trim())).toEqual([
      "ABC-1",
      "ABC-2",
    ]);
  });

  it("cycles the highlight with the arrow keys, wrapping both ways", () => {
    input.dispatchEvent(new Event("focus"));
    type("ABC");
    key("ArrowDown");
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
    key("ArrowDown"); // wraps back to the first
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    key("ArrowUp"); // wraps forward to the last
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
  });

  it("Enter with the list open emits the highlighted key, closed emits null", () => {
    input.dispatchEvent(new Event("focus"));
    type("ABC");
    key("ArrowDown");
    key("Enter");
    expect(host.enters).toEqual([{ key: "ABC-2", projectId: null }]);

    input.dispatchEvent(new Event("blur"));
    fixture.detectChanges();
    key("Enter");
    expect(host.enters).toEqual([{ key: "ABC-2", projectId: null }, null]);
  });

  it("Escape closes the list first, then emits escape when already closed", () => {
    input.dispatchEvent(new Event("focus"));
    type("ABC");
    expect(list()).toBeTruthy();
    key("Escape");
    expect(list()).toBeNull();
    expect(host.escapes).toBe(0); // the list-close Escape is swallowed
    key("Escape");
    expect(host.escapes).toBe(1);
  });

  it("clicking a row closes the list and emits the UPPERCASE-normalized key", () => {
    input.dispatchEvent(new Event("focus"));
    type("abc");
    const row = options()[0].querySelector("button") as HTMLElement;
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    fixture.detectChanges();
    expect(list()).toBeNull();
    expect(host.picks).toEqual([{ key: "ABC-1", projectId: null }]);
  });

  it("a history row renders the project badge of the entry that set it", async () => {
    const store = TestBed.inject(TimeStore);
    const rows = await exec.select<{ id: number }>(
      "INSERT OR IGNORE INTO projects (name) VALUES ('P1') RETURNING id",
    );
    const projectId = rows[0].id;
    host.history.set([entry("a", "ABC-1", projectId), entry("b", "ABC-2")]);
    await store.refresh();
    fixture.detectChanges();
    input.dispatchEvent(new Event("focus"));
    input.value = "abc";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    fixture.detectChanges();
    const first = options()[0];
    expect(first.textContent).toContain("ABC-1");
    expect(first.textContent).toContain("P1");
    // the second row's entry had no project: no badge for it
    expect(options()[1].textContent).not.toContain("P1");
    expect(host.picks).toEqual([]);
    (first.querySelector("button") as HTMLElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    fixture.detectChanges();
    expect(host.picks).toEqual([{ key: "ABC-1", projectId }]);
  });

  it("a projectless history row renders no badge", () => {
    input.dispatchEvent(new Event("focus"));
    type("ABC");
    expect(root.querySelectorAll("app-project-badge")).toHaveLength(0);
  });

  it("blur emits inputBlur", () => {
    input.dispatchEvent(new Event("focus"));
    input.dispatchEvent(new Event("blur"));
    fixture.detectChanges();
    expect(host.blurs).toBe(1);
  });

  it("stopClick swallows the input's click", () => {
    host.stopClick.set(true);
    fixture.detectChanges();
    const e = new MouseEvent("click", { bubbles: true, cancelable: true });
    input.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    // propagation: a listener on the host root must not have seen it
    let seen = false;
    root.addEventListener("click", () => (seen = true));
    input.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(seen).toBe(false);
  });

  it("invalid marks the input with the spartan attribute", () => {
    host.invalid.set(true);
    fixture.detectChanges();
    expect(input.getAttribute("data-spartan-invalid")).toBe("true");
  });

  describe("assigned section (split list, ticket 04)", () => {
    const assigned: AssignedSuggestion[] = [
      { key: "JIR-1", label: "Fix the leak" },
      { key: "JIR-2", label: "Write docs" },
    ];
    const open = (status: AssignedListStatus, rows: AssignedSuggestion[]) => {
      host.assignedStatus.set(status);
      host.assignedRows.set(rows);
      fixture.detectChanges();
      input.dispatchEvent(new Event("focus"));
      fixture.detectChanges();
    };
    const optionTexts = () => options().map((o) => o.textContent?.trim());
    const selectedText = () =>
      root
        .querySelector("ul[role=listbox] li[aria-selected='true']")
        ?.textContent?.trim();

    it("focus with an empty field opens the split list: history keys, separator, assigned rows, more…", () => {
      open("ok", assigned);
      expect(optionTexts()).toEqual([
        "ABC-1",
        "ABC-2",
        "DEF-9",
        "JIR-1 — Fix the leak",
        "JIR-2 — Write docs",
        "more…",
      ]);
      // the separator is in the listbox but never an option
      expect(
        root.querySelectorAll("ul[role=listbox] li[aria-hidden='true']"),
      ).toHaveLength(1);
      expect(host.focusCount).toBe(1); // focus rides out to the host
    });

    it("typing filters only the history section; assigned rows stay unchanged", () => {
      open("ok", assigned);
      input.value = "abc";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      fixture.detectChanges();
      expect(optionTexts()).toEqual([
        "ABC-1",
        "ABC-2",
        "JIR-1 — Fix the leak",
        "JIR-2 — Write docs",
        "more…",
      ]);
    });

    it("shows exactly one status row per content-less state, more… hidden for empty", () => {
      input.dispatchEvent(new Event("focus"));
      fixture.detectChanges();
      const list = () => root.querySelector("ul[role=listbox]") as HTMLElement;
      for (const [status, text, more] of [
        ["loading", "Lade…", true],
        ["empty", "Nichts zugewiesen", false],
        ["error", "Laden fehlgeschlagen", true],
      ] as [AssignedListStatus, string, boolean][]) {
        host.assignedStatus.set(status);
        host.assignedRows.set([]);
        fixture.detectChanges();
        expect(list().textContent).toContain(text);
        // the status row is visual only — never a role=option
        expect(options().map((o) => o.textContent?.trim())).not.toContain(text);
        expect(optionTexts().includes("more…")).toBe(more);
      }
    });

    it("no PAT: the single focusable row is 'Jira verbinden', no more…", () => {
      open("nopat", []);
      expect(optionTexts()).toEqual([
        "ABC-1",
        "ABC-2",
        "DEF-9",
        "Jira verbinden",
      ]);
      expect(
        root.querySelector("ul[role=listbox] li[aria-hidden='true']")
          ?.textContent,
      ).toBe(""); // only the empty separator — no status row
    });

    it("keyboard: one flattened series over both sections, wraps, separator/status never selected", () => {
      open("ok", assigned);
      expect(selectedText()).toBe("ABC-1");
      key("ArrowDown");
      expect(selectedText()).toBe("ABC-2");
      key("ArrowDown");
      expect(selectedText()).toBe("DEF-9");
      key("ArrowDown");
      expect(selectedText()).toBe("JIR-1 — Fix the leak");
      key("ArrowDown");
      expect(selectedText()).toBe("JIR-2 — Write docs");
      key("ArrowDown");
      expect(selectedText()).toBe("more…");
      key("ArrowDown");
      expect(selectedText()).toBe("ABC-1"); // wraps
      key("ArrowUp");
      expect(selectedText()).toBe("more…"); // wraps the other way
    });

    it("the index resets to the first row on every query change", () => {
      open("ok", assigned);
      key("ArrowDown");
      key("ArrowDown");
      expect(selectedText()).toBe("DEF-9");
      input.value = "def";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      fixture.detectChanges();
      expect(selectedText()).toBe("DEF-9"); // reset to the first row of the new series
    });

    it("Enter on an assigned row emits the UPPERCASE-normalized key only", () => {
      open("ok", [{ key: "jir-1", label: "Fix it" }]);
      key("ArrowDown");
      key("ArrowDown");
      key("ArrowDown"); // now on jir-1 (row 1 was selected from the start)
      key("Enter");
      expect(host.enters).toEqual([{ key: "JIR-1", projectId: null }]);
    });

    it("clicking an assigned row closes the list and picks its key", () => {
      open("ok", assigned);
      const row = options()[3].querySelector("button") as HTMLElement;
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      fixture.detectChanges();
      expect(list()).toBeNull();
      expect(host.picks).toEqual([{ key: "JIR-1", projectId: null }]);
    });

    it("an assigned row resolves its project from the history: badge + pick", async () => {
      const store = TestBed.inject(TimeStore);
      const rows = await exec.select<{ id: number }>(
        "INSERT OR IGNORE INTO projects (name) VALUES ('P2') RETURNING id",
      );
      const projectId = rows[0].id;
      host.history.set([entry("a", "JIR-1", projectId)]);
      host.assignedStatus.set("ok");
      host.assignedRows.set([{ key: "JIR-1", label: "Fix it" }]);
      await store.refresh();
      fixture.detectChanges();
      input.dispatchEvent(new Event("focus"));
      fixture.detectChanges();
      // row 0: the history key; row 1: the assigned row, both badged P2
      const assignedRow = options()[1];
      expect(assignedRow.textContent).toContain("JIR-1");
      expect(assignedRow.textContent).toContain("Fix it");
      expect(assignedRow.textContent).toContain("P2");
      (assignedRow.querySelector("button") as HTMLElement).dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
      fixture.detectChanges();
      expect(host.picks).toEqual([{ key: "JIR-1", projectId }]);
    });

    it("a host-resolved project badges an assigned row the history has never seen; the pick carries it", async () => {
      const store = TestBed.inject(TimeStore);
      const rows = await exec.select<{ id: number }>(
        "INSERT OR IGNORE INTO projects (name) VALUES ('P3') RETURNING id",
      );
      const projectId = rows[0].id;
      // no history entry for JIR-1: the rule's project is the only source
      host.assignedStatus.set("ok");
      host.assignedRows.set([
        { key: "JIR-1", label: "Fix it", projectId },
      ]);
      await store.refresh();
      fixture.detectChanges();
      input.dispatchEvent(new Event("focus"));
      fixture.detectChanges();
      const assignedRow = options()[3]; // history has no JIR-1 row
      expect(assignedRow.textContent).toContain("JIR-1");
      expect(assignedRow.textContent).toContain("P3"); // the rule's project badges the row
      (assignedRow.querySelector("button") as HTMLElement).dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
      fixture.detectChanges();
      expect(host.picks).toEqual([{ key: "JIR-1", projectId }]);
    });

    it("the host's project resolution wins over the history's", async () => {
      const store = TestBed.inject(TimeStore);
      const rows = await exec.select<{ id: number }>(
        "INSERT OR IGNORE INTO projects (name) VALUES ('P4'), ('P5') RETURNING id",
      );
      const [ledgerId, ruleId] = rows.map((r) => r.id);
      host.history.set([entry("a", "JIR-1", ledgerId)]);
      host.assignedStatus.set("ok");
      host.assignedRows.set([
        { key: "JIR-1", label: "Fix it", projectId: ruleId },
      ]);
      await store.refresh();
      fixture.detectChanges();
      input.dispatchEvent(new Event("focus"));
      fixture.detectChanges();
      const assignedRow = options()[1]; // history JIR-1 row + assigned row
      expect(assignedRow.textContent).toContain("P5"); // the rule's project, not P4
      expect(assignedRow.textContent).not.toContain("P4");
      (assignedRow.querySelector("button") as HTMLElement).dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
      fixture.detectChanges();
      expect(host.picks).toEqual([{ key: "JIR-1", projectId: ruleId }]);
    });

    it("Enter and click on more… close the list and emit actionSelected", () => {
      open("ok", assigned);
      for (let i = 0; i < 5; i++) key("ArrowDown"); // to more…
      key("Enter");
      expect(host.actions).toBe(1);
      expect(list()).toBeNull();
      // reopen and click the row
      input.dispatchEvent(new Event("focus"));
      fixture.detectChanges();
      const more = options().at(-1)?.querySelector("button") as HTMLElement;
      more.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      fixture.detectChanges();
      expect(host.actions).toBe(2);
      expect(list()).toBeNull();
    });

    it("the busy signal marks the listbox", () => {
      host.assignedBusy.set(true);
      open("loading", []);
      expect(list()?.getAttribute("aria-busy")).toBe("true");
    });
  });
});
