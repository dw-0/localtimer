import { Component, ViewChild, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../test-utils/node-sqlite-executor";
import { TimeEntry } from "../../data/domain";
import { EXECUTOR } from "../../data/executor";
import { TimeStore } from "../../data/time-store";
import { JiraKeySuggestion } from "./jira-key-suggestion.component";

function entry(description: string, jiraKey: string | null): TimeEntry {
  return {
    id: 0,
    description,
    startedAt: "2026-01-01T10:00:00+00:00",
    duration: 60,
    projectId: null,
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
      (pick)="picks.push($event)"
      (enter)="enters.push($event)"
      (escape)="onEscape()"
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
  picks: string[] = [];
  enters: (string | null)[] = [];
  escapes = 0;
  blurs = 0;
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

  beforeEach(async () => {
    const exec = new NodeSqliteExecutor();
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
    expect(host.enters).toEqual(["ABC-2"]);

    input.dispatchEvent(new Event("blur"));
    fixture.detectChanges();
    key("Enter");
    expect(host.enters).toEqual(["ABC-2", null]);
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
    expect(host.picks).toEqual(["ABC-1"]);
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
});
