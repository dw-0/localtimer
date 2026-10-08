import { TestBed } from "@angular/core/testing";
import { EXECUTOR } from "../../../data/executor";
import { AppSettings } from "./app-settings";

/** Stub executor answering SettingsService's `SELECT value FROM settings`. */
function makeExec(rows: Record<string, string>) {
  return {
    select: async <T>(
      _sql: string,
      params?: (string | number | boolean | null)[],
    ) => {
      const value = rows[String(params?.[0])];
      return (value === undefined ? [] : [{ value }]) as T[];
    },
    execute: async () => {},
  };
}

async function makeApp(rows: Record<string, string>): Promise<AppSettings> {
  await TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    providers: [{ provide: EXECUTOR, useValue: makeExec(rows) }],
  }).compileComponents();
  const app = TestBed.inject(AppSettings);
  await new Promise((r) => setTimeout(r, 0)); // fire-and-forget load() finishes
  return app;
}

describe("AppSettings.load", () => {
  it("applies a valid stored theme", async () => {
    const app = await makeApp({ theme: "dark" });
    expect(app.theme()).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("drops a corrupted stored theme, keeping the default", async () => {
    const app = await makeApp({ theme: "garbage" });
    expect(app.theme()).toBe("system");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("drops a corrupted stored accent, keeping the default", async () => {
    const app = await makeApp({ accent: "garbage" });
    expect(app.accent()).toBe("ember");
  });
});
