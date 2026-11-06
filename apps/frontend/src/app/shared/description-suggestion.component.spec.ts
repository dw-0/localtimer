import { Component, ViewChild, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../test-utils/node-sqlite-executor";
import { TimeEntry } from "../../data/domain";
import { EXECUTOR } from "../../data/executor";
import { TimeStore } from "../../data/time-store";
import {
  DescriptionSuggestion,
} from "./description-suggestion.component";

function entry(id: number, description: string): TimeEntry {
  return {
    id,
    description,
    startedAt: "2026-01-01T10:00:00+00:00",
    duration: 60,
    projectId: null,
    tagIds: [],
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
    options()[1].querySelector("button")!.dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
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
});
