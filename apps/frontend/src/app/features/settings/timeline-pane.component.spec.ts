import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../../data/executor";
import { AppSettings } from "./app-settings";
import { TimelinePane } from "./timeline-pane.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("TimelinePane", () => {
  let exec: NodeSqliteExecutor;

  async function renderPane() {
    await TestBed.configureTestingModule({
      imports: [TimelinePane],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    const fixture = TestBed.createComponent(TimelinePane);
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, fixture };
  }

  function coreInput(
    el: HTMLElement,
    which: "start" | "end",
  ): HTMLInputElement {
    return el.querySelector<HTMLInputElement>(
      `input[aria-label="Core working time ${which}"]`,
    )!;
  }

  function weekendBox(el: HTMLElement): HTMLButtonElement {
    return el.querySelector<HTMLButtonElement>(
      '#weekend-visible[role="checkbox"]',
    )!;
  }

  function setCoreTime(
    el: HTMLElement,
    fixture: { detectChanges(): void },
    which: "start" | "end",
    value: string,
  ) {
    const input = coreInput(el, which);
    input.value = value;
    input.dispatchEvent(new Event("change"));
    fixture.detectChanges();
  }

  beforeEach(() => {
    exec = new NodeSqliteExecutor();
  });

  it("shows the core working time inputs and the weekend toggle", async () => {
    const { el } = await renderPane();
    expect(el.textContent).toContain("Core working time");
    expect(coreInput(el, "start").value).toBe("08:00");
    expect(coreInput(el, "end").value).toBe("18:00");
    expect(el.textContent).toContain(
      "Highlighted on the day and week time axis",
    );
    expect(weekendBox(el).getAttribute("aria-checked")).toBe("true");
  });

  it("persists a consistent core time pair", async () => {
    const { el, fixture } = await renderPane();
    const settings = TestBed.inject(AppSettings);

    setCoreTime(el, fixture, "start", "09:30");

    expect(settings.coreStart()).toBe("09:30");
    expect(coreInput(el, "start").value).toBe("09:30");
    expect(el.textContent).not.toContain("Start must be before end");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'coreStart'"),
    ).toEqual([{ value: "09:30" }]);
  });

  it("rejects a start at or after the end, keeping the previous pair", async () => {
    const { el, fixture } = await renderPane();
    const settings = TestBed.inject(AppSettings);

    setCoreTime(el, fixture, "start", "20:00");

    expect(settings.coreStart()).toBe("08:00");
    expect(el.textContent).toContain("Start must be before end");
  });

  it("clears the error once a valid pair is entered", async () => {
    const { el, fixture } = await renderPane();
    setCoreTime(el, fixture, "start", "20:00");
    expect(el.textContent).toContain("Start must be before end");

    setCoreTime(el, fixture, "start", "07:00");
    expect(el.textContent).not.toContain("Start must be before end");
  });

  it("persists the weekend visibility toggle", async () => {
    const { el, fixture } = await renderPane();
    const settings = TestBed.inject(AppSettings);

    weekendBox(el).click();
    await flush();
    fixture.detectChanges();

    expect(settings.weekendVisible()).toBe(false);
    expect(weekendBox(el).getAttribute("aria-checked")).toBe("false");
    expect(
      await exec.select(
        "SELECT value FROM settings WHERE key = 'weekendVisible'",
      ),
    ).toEqual([{ value: "0" }]);
  });
});
