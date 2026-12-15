import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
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

describe("AppSettings first paint", () => {
  it("applies the matchMedia-derived theme synchronously at construction, before the stored load resolves", async () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q === "(prefers-color-scheme: dark)",
      media: q,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    try {
      await TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        providers: [{ provide: EXECUTOR, useValue: makeExec({}) }],
      }).compileComponents();
      document.documentElement.classList.remove("dark");
      TestBed.inject(AppSettings);
      // no await: the six settings.get round-trips have not resolved yet
      expect(document.documentElement.classList.contains("dark")).toBe(true);
    } finally {
      window.matchMedia = original;
      document.documentElement.classList.remove("dark");
    }
  });
});

describe("AppSettings core time & weekend", () => {
  it("defaults to 08:00–18:00 with weekends visible when unset", async () => {
    const app = await makeApp({});
    expect(app.coreStart()).toBe("08:00");
    expect(app.coreEnd()).toBe("18:00");
    expect(app.weekendVisible()).toBe(true);
    expect(app.coreWindow()).toEqual({
      startSec: 8 * 3600,
      endSec: 18 * 3600,
    });
  });

  it("applies valid stored core times", async () => {
    const app = await makeApp({ coreStart: "09:00", coreEnd: "17:30" });
    expect(app.coreWindow()).toEqual({
      startSec: 9 * 3600,
      endSec: 17 * 3600 + 30 * 60,
    });
  });

  it("drops inverted or corrupted stored core times, keeping the defaults", async () => {
    const inverted = await makeApp({ coreStart: "18:00", coreEnd: "08:00" });
    expect(inverted.coreStart()).toBe("08:00");
    expect(inverted.coreEnd()).toBe("18:00");
    const corrupted = await makeApp({ coreStart: "garbage", coreEnd: "18:00" });
    expect(corrupted.coreStart()).toBe("08:00");
    expect(corrupted.coreEnd()).toBe("18:00");
  });

  it("applies a stored weekendVisible of 0", async () => {
    const app = await makeApp({ weekendVisible: "0" });
    expect(app.weekendVisible()).toBe(false);
  });

  it("setCoreTimes rejects start >= end and persists valid pairs", async () => {
    const app = await makeApp({});
    expect(app.setCoreTimes("12:00", "11:00")).toBe(false);
    expect(app.coreStart()).toBe("08:00");
    expect(app.coreEnd()).toBe("18:00");
    expect(app.setCoreTimes("09:00", "17:00")).toBe(true);
    expect(app.coreStart()).toBe("09:00");
    expect(app.coreEnd()).toBe("17:00");
  });
});

describe("AppSettings jira mode", () => {
  it("defaults to off when unset", async () => {
    const app = await makeApp({});
    expect(app.jiraMode()).toBe(false);
  });

  it("applies a stored jiraMode of 1 and drops corrupted values", async () => {
    const on = await makeApp({ jiraMode: "1" });
    expect(on.jiraMode()).toBe(true);
    const off = await makeApp({ jiraMode: "0" });
    expect(off.jiraMode()).toBe(false);
    const corrupted = await makeApp({ jiraMode: "garbage" });
    expect(corrupted.jiraMode()).toBe(false);
  });

  it("setJiraMode flips the signal and persists as 1/0", async () => {
    const writes: (string | null)[][] = [];
    const recording = {
      select: async <T>(): Promise<T[]> => [] as T[],
      execute: async (
        _sql: string,
        params?: (string | number | boolean | null)[],
      ) => {
        writes.push((params ?? []) as (string | null)[]);
      },
    };
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: recording }],
    }).compileComponents();
    const app = TestBed.inject(AppSettings);
    await new Promise((r) => setTimeout(r, 0));

    app.setJiraMode(true);
    expect(app.jiraMode()).toBe(true);
    expect(writes).toContainEqual(["jiraMode", "1"]);

    app.setJiraMode(false);
    expect(app.jiraMode()).toBe(false);
    expect(writes).toContainEqual(["jiraMode", "0"]);
  });
});

describe("AppSettings rounding", () => {
  it("defaults to off, 15-minute, nearest when unset", async () => {
    const app = await makeApp({});
    expect(app.roundingEnabled()).toBe(false);
    expect(app.roundingIncrement()).toBe(15);
    expect(app.roundingMode()).toBe("nearest");
  });

  it("applies valid stored rounding settings", async () => {
    const app = await makeApp({
      roundingEnabled: "1",
      roundingIncrement: "30",
      roundingMode: "up",
    });
    expect(app.roundingEnabled()).toBe(true);
    expect(app.roundingIncrement()).toBe(30);
    expect(app.roundingMode()).toBe("up");
  });

  it("drops corrupted stored rounding settings, keeping the defaults", async () => {
    const app = await makeApp({
      roundingEnabled: "garbage",
      roundingIncrement: "abc",
      roundingMode: "sideways",
    });
    expect(app.roundingEnabled()).toBe(false);
    expect(app.roundingIncrement()).toBe(15);
    expect(app.roundingMode()).toBe("nearest");
  });

  it("setRoundingEnabled flips the signal", async () => {
    const app = await makeApp({});
    app.setRoundingEnabled(true);
    expect(app.roundingEnabled()).toBe(true);
    app.setRoundingEnabled(false);
    expect(app.roundingEnabled()).toBe(false);
  });

  it("setRoundingIncrement accepts integer > 0 and ignores the rest", async () => {
    const app = await makeApp({});
    app.setRoundingIncrement(30);
    expect(app.roundingIncrement()).toBe(30);
    app.setRoundingIncrement(0);
    expect(app.roundingIncrement()).toBe(30);
    app.setRoundingIncrement(-5);
    expect(app.roundingIncrement()).toBe(30);
    app.setRoundingIncrement(2.5);
    expect(app.roundingIncrement()).toBe(30);
  });

  it("setRoundingMode sets the signal for each valid mode", async () => {
    const app = await makeApp({});
    app.setRoundingMode("up");
    expect(app.roundingMode()).toBe("up");
    app.setRoundingMode("down");
    expect(app.roundingMode()).toBe("down");
    app.setRoundingMode("nearest");
    expect(app.roundingMode()).toBe("nearest");
  });
});

describe("AppSettings rounding persistence", () => {
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  it("setRoundingEnabled(true) persists the full rate row", async () => {
    const writes: (string | null)[][] = [];
    const recording = {
      select: async <T>(): Promise<T[]> => [] as T[],
      execute: async (
        _sql: string,
        params?: (string | number | boolean | null)[],
      ) => {
        writes.push((params ?? []) as (string | null)[]);
      },
    };
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: recording }],
    }).compileComponents();
    const app = TestBed.inject(AppSettings);
    await flush();

    writes.length = 0;
    app.setRoundingEnabled(true);
    expect(app.roundingEnabled()).toBe(true);
    expect(writes).toContainEqual(["roundingEnabled", "1"]);
    expect(writes).toContainEqual(["roundingIncrement", "15"]);
    expect(writes).toContainEqual(["roundingMode", "nearest"]);

    // A user-chosen rate is persisted as chosen, not as the default.
    app.setRoundingIncrement(30);
    app.setRoundingMode("up");
    writes.length = 0;
    app.setRoundingEnabled(false);
    // Disabling writes only the flag; the rate rows stay as they are.
    expect(writes).toEqual([["roundingEnabled", "0"]]);
  });

  async function seededApp(rows: Record<string, string>): Promise<{
    app: AppSettings;
    exec: NodeSqliteExecutor;
  }> {
    const exec = new NodeSqliteExecutor();
    for (const [key, value] of Object.entries(rows)) {
      await exec.execute("INSERT INTO settings (key, value) VALUES (?, ?)", [
        key,
        value,
      ]);
    }
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    const app = TestBed.inject(AppSettings);
    await flush();
    await flush(); // load() -> self-heal write has landed
    return { app, exec };
  }

  const incrementRow = (exec: NodeSqliteExecutor) =>
    exec.select("SELECT value FROM settings WHERE key = 'roundingIncrement'");

  it("self-heals an enabled rate whose increment row is missing", async () => {
    // The reported fresh-install state: only the flag was ever persisted.
    const { app, exec } = await seededApp({ roundingEnabled: "1" });
    expect(app.roundingEnabled()).toBe(true);
    expect(app.roundingIncrement()).toBe(15);
    expect(await incrementRow(exec)).toEqual([{ value: "15" }]);
  });

  it("self-heals a corrupt increment while rounding is enabled", async () => {
    const { exec } = await seededApp({
      roundingEnabled: "1",
      roundingIncrement: "abc",
    });
    expect(await incrementRow(exec)).toEqual([{ value: "15" }]);
  });

  it("leaves the rate row alone when rounding is off", async () => {
    const { exec } = await seededApp({ roundingEnabled: "0" });
    expect(await incrementRow(exec)).toEqual([]);
  });

  it("keeps a stored valid increment untouched on load", async () => {
    const { exec } = await seededApp({
      roundingEnabled: "1",
      roundingIncrement: "30",
    });
    expect(await incrementRow(exec)).toEqual([{ value: "30" }]);
  });
});

// Moved out of settings-dialog.component.spec.ts: these are AppSettings
// behaviours (root DOM side effects + persistence), not dialog behaviours.
describe("AppSettings theme and accent persistence", () => {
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

  async function newApp(exec: NodeSqliteExecutor): Promise<TestBed> {
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    return TestBed;
  }

  let exec: NodeSqliteExecutor;

  beforeEach(() => {
    exec = new NodeSqliteExecutor();
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset["accent"];
  });

  afterEach(() => {
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset["accent"];
    jest.restoreAllMocks();
  });

  it("system (default) follows the OS dark preference", async () => {
    stubMedia(true);
    await newApp(exec);
    const settings = TestBed.inject(AppSettings);
    await flush();
    expect(settings.theme()).toBe("system");
    expect(document.documentElement.classList).toContain("dark");
  });

  it("an explicit light override wins over an OS dark preference", async () => {
    stubMedia(true);
    await newApp(exec);
    const settings = TestBed.inject(AppSettings);
    await flush();
    expect(document.documentElement.classList).toContain("dark"); // system dark

    settings.setTheme("light");
    await flush();
    expect(document.documentElement.classList).not.toContain("dark");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'theme'"),
    ).toEqual([{ value: "light" }]);
  });

  it("a theme override persists across reload", async () => {
    // launch 1: the user picks dark
    await newApp(exec);
    const first = TestBed.inject(AppSettings);
    first.setTheme("dark");
    await flush();
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'theme'"),
    ).toEqual([{ value: "dark" }]);

    // launch 2: a fresh app on the same database, no user interaction
    await newApp(exec);
    document.documentElement.classList.remove("dark");
    const second = TestBed.inject(AppSettings);
    await flush();

    expect(second.theme()).toBe("dark");
    expect(document.documentElement.classList).toContain("dark");
  });

  it("an accent override applies to the root and persists across reload", async () => {
    await newApp(exec);
    const first = TestBed.inject(AppSettings);
    await flush();
    expect(first.accent()).toBe("ember"); // default
    expect(document.documentElement.dataset["accent"]).toBe("ember");

    first.setAccent("moss");
    await flush();
    expect(document.documentElement.dataset["accent"]).toBe("moss");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'accent'"),
    ).toEqual([{ value: "moss" }]);

    await newApp(exec);
    delete document.documentElement.dataset["accent"];
    const second = TestBed.inject(AppSettings);
    await flush();

    expect(second.accent()).toBe("moss");
    expect(document.documentElement.dataset["accent"]).toBe("moss");
  });
});
