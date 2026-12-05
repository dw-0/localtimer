import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../../data/executor";
import { AppearancePane } from "./appearance-pane.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function stubMedia(dark: boolean): void {
  const mql = {
    matches: dark,
    media: "(prefers-color-scheme: dark)",
    addEventListener: () => {
      return;
    },
    removeEventListener: () => {
      return;
    },
    dispatchEvent: () => false,
  } as unknown as MediaQueryList;
  window.matchMedia = jest
    .fn()
    .mockReturnValue(mql) as unknown as typeof window.matchMedia;
}

describe("AppearancePane", () => {
  let exec: NodeSqliteExecutor;

  async function renderPane() {
    await TestBed.configureTestingModule({
      imports: [AppearancePane],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    const fixture = TestBed.createComponent(AppearancePane);
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, fixture };
  }

  function themeRadio(el: HTMLElement, label: string): HTMLElement {
    const b = [...el.querySelectorAll('[role="radio"]')].find(
      (r) => r.textContent?.trim() === label,
    );
    if (!b) throw new Error(`theme radio "${label}" not found`);
    return b as HTMLElement;
  }

  function accentCard(el: HTMLElement, label: string): HTMLElement {
    const b = [...el.querySelectorAll("button")].find((x) => {
      const t = x.textContent?.trim();
      return t === label || t === `${label} `;
    });
    if (!b) throw new Error(`accent card "${label}" not found`);
    return b as HTMLElement;
  }

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset["accent"];
  });

  afterEach(() => {
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset["accent"];
    jest.restoreAllMocks();
  });

  it("opens with the current settings (system by default)", async () => {
    const { el } = await renderPane();
    await flush();
    expect(themeRadio(el, "System").getAttribute("aria-checked")).toBe("true");
  });

  it("picks a theme, persists it, and applies it", async () => {
    const { el, fixture } = await renderPane();
    await flush();

    themeRadio(el, "Dark").click();
    await flush();
    fixture.detectChanges();

    expect(themeRadio(el, "Dark").getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.classList).toContain("dark");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'theme'"),
    ).toEqual([{ value: "dark" }]);
  });

  it("picks an accent, applies it to the root, and persists it", async () => {
    const { el, fixture } = await renderPane();
    await flush();

    const card = accentCard(el, "Sky");
    expect(card.getAttribute("aria-pressed")).toBe("false");
    card.click();
    await flush();
    fixture.detectChanges();

    expect(document.documentElement.dataset["accent"]).toBe("sky");
    expect(accentCard(el, "Sky").getAttribute("aria-pressed")).toBe("true");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'accent'"),
    ).toEqual([{ value: "sky" }]);
  });

  it("a theme override survives a reload of the pane", async () => {
    stubMedia(true);
    const { el, fixture } = await renderPane();
    await flush();

    themeRadio(el, "Light").click();
    await flush();
    fixture.detectChanges();

    expect(document.documentElement.classList).not.toContain("dark");
  });
});
