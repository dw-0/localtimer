import { TestBed } from "@angular/core/testing";
import { toast } from "@spartan-ng/brain/sonner";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../../data/executor";
import { TimeStore } from "../../../data/time-store";
import { AppSettings } from "./app-settings";
import { RoundingSection } from "./rounding-section.component";

jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: {
    error: jest.fn(),
    success: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
  },
}));

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("RoundingSection", () => {
  let exec: NodeSqliteExecutor;

  async function renderSection(enabled = true) {
    await TestBed.configureTestingModule({
      imports: [RoundingSection],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    const settings = TestBed.inject(AppSettings);
    settings.setRoundingEnabled(enabled);
    const fixture = TestBed.createComponent(RoundingSection);
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, fixture, settings };
  }

  function incrementSelect(el: HTMLElement): HTMLSelectElement {
    return el.querySelector<HTMLSelectElement>(
      'select[aria-label="Rounding increment"]',
    )!;
  }

  function modeSelect(el: HTMLElement): HTMLSelectElement {
    return el.querySelector<HTMLSelectElement>(
      'select[aria-label="Rounding mode"]',
    )!;
  }

  function recomputeBtn(el: HTMLElement): HTMLButtonElement {
    return [...el.querySelectorAll("button")].find((b) =>
      /Recomput/.test(b.textContent ?? ""),
    )! as HTMLButtonElement;
  }

  beforeEach(() => {
    exec = new NodeSqliteExecutor();
  });

  afterEach(() => {
    (toast.success as jest.Mock).mockClear();
    (toast.error as jest.Mock).mockClear();
  });

  it("hides the increment, mode and recompute controls while rounding is off", async () => {
    const { el, settings } = await renderSection(false);
    settings.setRoundingEnabled(false);
    await flush();
    expect(el.textContent).toContain(
      "Round tracked time to a billable increment",
    );
    expect(incrementSelect(el)).toBeNull();
    expect(recomputeBtn(el)).toBeUndefined();
  });

  it("selects the stored increment and mode", async () => {
    const { el, settings } = await renderSection();
    settings.setRoundingIncrement(30);
    settings.setRoundingMode("up");
    await flush();
    expect(incrementSelect(el).value).toBe("30");
    expect(modeSelect(el).value).toBe("up");
  });

  it("offers a custom increment for a value outside the presets", async () => {
    const { el, settings } = await renderSection();
    settings.setRoundingIncrement(45);
    await flush();
    expect(incrementSelect(el).value).toBe("custom");
    const custom = el.querySelector<HTMLInputElement>(
      'input[aria-label="Custom rounding increment (minutes)"]',
    )!;
    expect(custom.value).toBe("45");
  });

  it("persists a preset increment and a custom one", async () => {
    const { el, fixture, settings } = await renderSection();

    incrementSelect(el).value = "60";
    incrementSelect(el).dispatchEvent(new Event("change"));
    await flush();
    fixture.detectChanges();
    expect(settings.roundingIncrement()).toBe(60);

    // the number input only appears for an increment outside the presets
    settings.setRoundingIncrement(45);
    await flush();
    fixture.detectChanges();
    const custom = el.querySelector<HTMLInputElement>(
      'input[aria-label="Custom rounding increment (minutes)"]',
    )!;
    custom.value = "20";
    custom.dispatchEvent(new Event("change"));
    await flush();
    fixture.detectChanges();
    expect(settings.roundingIncrement()).toBe(20);
  });

  it("ignores a custom increment the settings reject (zero)", async () => {
    const { el, fixture, settings } = await renderSection();
    settings.setRoundingIncrement(45);
    await flush();
    fixture.detectChanges();
    const custom = el.querySelector<HTMLInputElement>(
      'input[aria-label="Custom rounding increment (minutes)"]',
    )!;
    custom.value = "0";
    custom.dispatchEvent(new Event("change"));
    await flush();
    fixture.detectChanges();
    expect(settings.roundingIncrement()).toBe(45);
  });

  it("persists the rounding mode and ignores an unknown one", async () => {
    const { el, fixture, settings } = await renderSection();

    modeSelect(el).value = "down";
    modeSelect(el).dispatchEvent(new Event("change"));
    await flush();
    fixture.detectChanges();
    expect(settings.roundingMode()).toBe("down");

    modeSelect(el).value = "sideways";
    modeSelect(el).dispatchEvent(new Event("change"));
    await flush();
    fixture.detectChanges();
    expect(settings.roundingMode()).toBe("down");
  });

  it("recompute all refreshes the store and toasts the touched count", async () => {
    const { el, fixture } = await renderSection();
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('worked', '2026-10-02T08:30:15+02:00', 5400)",
    );
    const store = TestBed.inject(TimeStore);
    TestBed.inject(AppSettings).setRoundingIncrement(15);
    await store.refresh();
    await flush(); // the rounding settings reach the settings table

    recomputeBtn(el).click();
    fixture.detectChanges();
    expect(recomputeBtn(el).textContent).toContain("Recomputing…");
    expect(recomputeBtn(el).disabled).toBe(true);

    await flush();
    await flush();
    fixture.detectChanges();

    expect(toast.success).toHaveBeenCalledWith(
      "Recomputed billed time for 1 entries",
    );
    expect(store.entries()[0].billed).toBe(5400);
    expect(recomputeBtn(el).disabled).toBe(false);
  });
});
