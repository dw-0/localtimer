import { Component, ViewChild, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../test-utils/node-sqlite-executor";
import { TimeEntry } from "../../data/domain";
import { EXECUTOR } from "../../data/executor";
import { TimeStore } from "../../data/time-store";
import { DescriptionSuggestion } from "./description-suggestion.component";

function entry(
  id: number,
  description: string,
  jiraKey: string | null = null,
): TimeEntry {
  return {
    id,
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
  imports: [DescriptionSuggestion],
  template: `
    <app-desc-suggestion
      [text]="text()"
      (textChange)="text.set($event)"
      [history]="history()"
      [showJiraKey]="showJiraKey()"
      [multiline]="multiline()"
      ariaLabel="Edit description"
      inputClass="w-full"
      [stopClick]="stopClick()"
      (pick)="picks.push($event)"
      (enter)="enters.push($event)"
      (escape)="onEscape()"
      (inputBlur)="onBlurOut()" />
  `,
})
class Host {
  @ViewChild(DescriptionSuggestion)
  comp?: DescriptionSuggestion;
  readonly text = signal("");
  readonly history = signal<TimeEntry[]>([]);
  readonly stopClick = signal(false);
  readonly showJiraKey = signal(false);
  readonly multiline = signal(false);
  picks: unknown[] = [];
  enters: unknown[] = [];
  escapes = 0;
  blurs = 0;
  onEscape(): void {
    this.escapes++;
  }
  onBlurOut(): void {
    this.blurs++;
  }
}

describe("DescriptionSuggestion", () => {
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
    host.history.set([entry(1, "Write report"), entry(2, "Write notes")]);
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
    host.text.set("Write report");
    fixture.detectChanges();
    input.dispatchEvent(new Event("focus"));
    fixture.detectChanges();
    expect(list()).toBeNull();
  });

  it("opens the list on a real change from the focused value", () => {
    host.text.set("Write report");
    fixture.detectChanges();
    input.dispatchEvent(new Event("focus"));
    type("rite");
    expect(options().map((o) => o.textContent?.trim())).toEqual([
      "Write report",
      "Write notes",
    ]);
  });

  it("cycles the highlight with the arrow keys, wrapping both ways", () => {
    input.dispatchEvent(new Event("focus"));
    fixture.detectChanges();
    type("rite");
    key("ArrowDown");
    key("ArrowDown");
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    key("ArrowUp");
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
  });

  it("emits enter with the highlighted suggestion, null when closed", () => {
    input.dispatchEvent(new Event("focus"));
    fixture.detectChanges();
    key("Enter");
    expect(host.enters).toEqual([null]);
    type("rite");
    key("ArrowDown");
    key("Enter");
    expect(host.enters[1]).toMatchObject({ description: "Write notes" });
  });

  it("escape closes an open list without emitting, and emits when closed", () => {
    input.dispatchEvent(new Event("focus"));
    fixture.detectChanges();
    type("rite");
    key("Escape");
    expect(list()).toBeNull();
    expect(host.escapes).toBe(0);
    key("Escape");
    expect(host.escapes).toBe(1);
  });

  it("a row click emits pick with that row and closes the list", () => {
    input.dispatchEvent(new Event("focus"));
    fixture.detectChanges();
    type("rite");
    options()[1]
      .querySelector("button")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    fixture.detectChanges();
    expect(host.picks).toHaveLength(1);
    expect(host.picks[0]).toMatchObject({ description: "Write notes" });
    expect(list()).toBeNull();
  });

  it("stopClick swallows the input click so row handlers never fire", () => {
    const spy = jest.fn();
    root.addEventListener("click", spy);
    input.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(spy).toHaveBeenCalled();
    host.stopClick.set(true);
    fixture.detectChanges();
    input.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("emits inputBlur when focus leaves the input", () => {
    input.dispatchEvent(new Event("focus"));
    input.dispatchEvent(new Event("blur"));
    fixture.detectChanges();
    expect(host.blurs).toBe(1);
  });

  it("focus() focuses and selects the whole value", () => {
    host.text.set("ab");
    fixture.detectChanges();
    host.comp!.focus();
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(2);
  });

  describe("multiline (dialog textarea)", () => {
    let area: HTMLTextAreaElement;
    beforeEach(() => {
      host.multiline.set(true);
      host.text.set("");
      fixture.detectChanges();
      area = root.querySelector("textarea") as HTMLTextAreaElement;
    });

    it("renders a textarea, not an input, without the fixed height", () => {
      expect(root.querySelector("input")).toBeNull();
      expect(area.classList).toContain("min-h-24");
      expect(area.classList).toContain("resize-y");
      for (const c of area.classList) {
        expect(c).not.toMatch(/^h-[\d.]+$/);
      }
    });

    it("Enter inserts a newline: no enter emit, text keeps the \n", () => {
      area.dispatchEvent(new Event("focus"));
      area.value = "line one\nline two";
      area.dispatchEvent(new Event("input", { bubbles: true }));
      fixture.detectChanges();
      area.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      fixture.detectChanges();
      expect(host.enters).toEqual([]);
      expect(host.text()).toBe("line one\nline two");
    });
  });
  describe("jira key display (jira mode)", () => {
    beforeEach(() => {
      host.history.set([
        entry(1, "Write report", "ABC-1"),
        entry(2, "Write notes"),
      ]);
    });
    it("mode on: the key shows next to the project/tags area; keyless rows show none", () => {
      host.showJiraKey.set(true);
      fixture.detectChanges();
      input.dispatchEvent(new Event("focus"));
      type("rite");
      const [keyed, keyless] = options();
      expect(keyed.textContent).toContain("ABC-1");
      expect(keyed.textContent).toContain("Write report");
      expect(keyless.textContent).not.toContain("ABC-");
    });
    it("mode off: no key is shown, even when the suggestion carries one", () => {
      host.showJiraKey.set(false);
      fixture.detectChanges();
      input.dispatchEvent(new Event("focus"));
      type("rite");
      expect(options().map((o) => o.textContent)).not.toContain(
        expect.stringContaining("ABC-1"),
      );
      expect(options()[0].textContent).toContain("Write report");
    });
    it("the picked and entered suggestion carries the key for adoption", () => {
      input.dispatchEvent(new Event("focus"));
      fixture.detectChanges();
      type("rite");
      key("Enter");
      expect(host.enters[0]).toMatchObject({
        description: "Write report",
        jiraKey: "ABC-1",
      });
      type("rite");
      options()[0]
        .querySelector("button")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      fixture.detectChanges();
      expect(host.picks[0]).toMatchObject({ jiraKey: "ABC-1" });
      type("rite");
      key("ArrowDown");
      key("Enter");
      expect(host.enters[1]).toMatchObject({ jiraKey: null });
    });
  });
});
