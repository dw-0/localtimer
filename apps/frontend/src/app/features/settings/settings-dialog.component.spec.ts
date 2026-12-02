import { TestBed } from "@angular/core/testing";
import { toast } from "@spartan-ng/brain/sonner";
import { invoke } from "@tauri-apps/api/core";
import {
  buttonIn,
  dialogRoot,
  topDialogRoot,
  waitFor,
} from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { parseCsv } from "../../../data/csv";
import { CsvService } from "../../../data/csv.service";
import { EXECUTOR } from "../../../data/executor";
import { JiraService } from "../../../data/jira.service";
import { TimeStore } from "../../../data/time-store";
import { Timer } from "../timer/timer";
import { TimerHeader } from "../timer/timer-header.component";
import { AppSettings } from "./app-settings";

jest.mock("@tauri-apps/api/core", () => ({ invoke: jest.fn() }));
jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: {
    error: jest.fn(),
    success: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
  },
}));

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
  await TestBed.configureTestingModule({
    providers: [{ provide: EXECUTOR, useValue: exec }],
  }).compileComponents();
  return TestBed;
}

describe("AppSettings (theme)", () => {
  afterEach(() => {
    document.documentElement.classList.remove("dark");
    jest.restoreAllMocks();
  });

  it("system (default) follows the OS dark preference", async () => {
    stubMedia(true);
    await newApp(new NodeSqliteExecutor());
    const settings = TestBed.inject(AppSettings);
    await flush();
    expect(settings.theme()).toBe("system");
    expect(document.documentElement.classList).toContain("dark");
  });

  it("an explicit light override wins over an OS dark preference", async () => {
    stubMedia(true);
    const exec = new NodeSqliteExecutor();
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
    const exec = new NodeSqliteExecutor();

    // launch 1: the user picks dark
    await newApp(exec);
    const first = TestBed.inject(AppSettings);
    first.setTheme("dark");
    await flush();
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'theme'"),
    ).toEqual([{ value: "dark" }]);

    // launch 2: a fresh app on the same database, no user interaction
    await TestBed.resetTestingModule();
    await newApp(exec);
    document.documentElement.classList.remove("dark");
    const second = TestBed.inject(AppSettings);
    await flush();

    expect(second.theme()).toBe("dark");
    expect(document.documentElement.classList).toContain("dark");
  });
});

describe("AppSettings (accent)", () => {
  afterEach(() => {
    delete document.documentElement.dataset["accent"];
    jest.restoreAllMocks();
  });

  it("an accent override applies to the root and persists across reload", async () => {
    const exec = new NodeSqliteExecutor();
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

    await TestBed.resetTestingModule();
    await newApp(exec);
    delete document.documentElement.dataset["accent"];
    const second = TestBed.inject(AppSettings);
    await flush();
    expect(second.accent()).toBe("moss");
    expect(document.documentElement.dataset["accent"]).toBe("moss");
  });
});

describe("SettingsDialog (from the header)", () => {
  let exec: NodeSqliteExecutor;
  const TOGGL_SAMPLE = `Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags
"test@example.com","","web/frontend","","chore | fix, docs, review","No","2026-09-28","07:00:50","2026-09-28","08:30:13","01:29:23",""
"test@example.com","","cloud/ops","","setup laptop","No","2026-10-01","13:49:41","2026-10-01","14:04:41","00:15:00",""
"test@example.com","","","","","No","2026-10-03","17:20:33","2026-10-03","17:20:35","00:00:02",""`;

  /**
   * Stub of the Tauri command boundary: component tests never touch the
   * keychain or the network, only the UI states the service reports.
   */
  function jiraUserStub(partial: Record<string, unknown> = {}) {
    return {
      name: "jdoe",
      displayName: "Doe, Jane",
      email: "jane.doe@example.com",
      timeZone: "Europe/Berlin",
      avatarUrl: null,
      ...partial,
    };
  }

  function defaultJiraStub() {
    return {
      patStatus: jest.fn().mockResolvedValue({ connected: false, last4: null }),
      savePat: jest.fn().mockResolvedValue(undefined),
      deletePat: jest.fn().mockResolvedValue(undefined),
      testConnection: jest.fn().mockResolvedValue(jiraUserStub()),
      validateIssue: jest.fn(),
      connect: jest.fn(),
      disconnect: jest.fn().mockResolvedValue(undefined),
      getAvatar: jest.fn().mockResolvedValue(null),
    };
  }

  async function openSettings(jira: unknown = defaultJiraStub()) {
    await TestBed.configureTestingModule({
      imports: [TimerHeader],
      providers: [
        { provide: EXECUTOR, useValue: exec },
        { provide: JiraService, useValue: jira },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(TimerHeader);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const settingsBtn = [...el.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Settings",
    );
    if (!settingsBtn) throw new Error("settings button not found");
    settingsBtn.click();
    await flush();
    fixture.detectChanges();
    return { el, fixture, dialog: dialogRoot() };
  }

  function exportBtnFrom(dialog: HTMLElement): HTMLButtonElement {
    const b = [...dialog.querySelectorAll("button")].find(
      (x) => x.textContent?.trim() === "Export",
    );
    if (!b) throw new Error("export button not found");
    return b as HTMLButtonElement;
  }

  async function expectExportEnabled(
    dialog: HTMLElement,
    fixture: unknown,
  ): Promise<void> {
    const t0 = Date.now();
    while (exportBtnFrom(dialog).disabled) {
      if (Date.now() - t0 > 2000) {
        throw new Error("export button never enabled");
      }
      await flush();
      (fixture as { detectChanges(): void }).detectChanges();
    }
  }

  function themeRadio(dialog: HTMLElement, label: string): HTMLElement {
    const b = [...dialog.querySelectorAll('[role="radio"]')].find(
      (r) => r.textContent?.trim() === label,
    );
    if (!b) throw new Error(`theme radio "${label}" not found`);
    return b as HTMLElement;
  }

  function accentCard(dialog: HTMLElement, label: string): HTMLElement {
    const b = [...dialog.querySelectorAll("button")].find((x) => {
      const t = x.textContent?.trim();
      return t === label || t === `${label} `;
    });
    if (!b) throw new Error(`accent card "${label}" not found`);
    return b as HTMLElement;
  }

  async function openPane(
    dialog: HTMLElement,
    fixture: { detectChanges(): void },
    label: string,
  ): Promise<void> {
    const b = [...dialog.querySelectorAll("button")].find(
      (x) => x.textContent?.trim() === label,
    );
    if (!b) throw new Error(`pane "${label}" not found`);
    b.click();
    await flush();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset["accent"];
  });

  afterEach(() => {
    delete (window as Record<string, unknown>).__TAURI_INTERNALS__;
    localStorage.removeItem("localtimer.lastExportDir");
  });

  it("opens on the Timeline pane and switches sections", async () => {
    const { dialog, fixture } = await openSettings();
    expect(dialog.textContent).toContain("Core working time");
    expect(dialog.textContent).not.toContain(
      "CSV in and out of your time entries",
    );

    await openPane(dialog, fixture, "Data");
    expect(dialog.textContent).toContain("CSV in and out of your time entries");
    expect(dialog.textContent).not.toContain("Core working time");

    await openPane(dialog, fixture, "Timeline");
    expect(dialog.textContent).toContain("Core working time");
  });

  describe("about pane", () => {
    afterEach(() => {
      (invoke as jest.Mock).mockReset();
    });
    it("shows version, build, build date and commit from app_meta", async () => {
      (invoke as jest.Mock).mockImplementation((cmd: string) => {
        if (cmd === "app_meta") {
          return Promise.resolve({
            version: "1.1.0-beta.1",
            build: "142",
            build_date: "2026-07-15",
            commit: "a1b2c3d4e5f6",
          });
        }
        return Promise.reject(new Error(`unexpected command ${cmd}`));
      });
      const { dialog, fixture } = await openSettings();
      await openPane(dialog, fixture, "About");
      expect(dialog.textContent).toContain("About Localtimer");
      expect(dialog.textContent).toContain("1.1.0-beta.1");
      expect(dialog.textContent).toContain("beta");
      expect(dialog.textContent).toContain("#142");
      expect(dialog.textContent).toContain("2026-07-15");
      expect(dialog.textContent).toContain("a1b2c3d");
    });

    it("shows no pre-release badge for a plain release version", async () => {
      (invoke as jest.Mock).mockImplementation((cmd: string) => {
        if (cmd === "app_meta") {
          return Promise.resolve({
            version: "1.0.0",
            build: null,
            build_date: null,
            commit: null,
          });
        }
        return Promise.reject(new Error(`unexpected command ${cmd}`));
      });
      const { dialog, fixture } = await openSettings();
      await openPane(dialog, fixture, "About");
      expect(dialog.textContent).toContain("1.0.0");
      expect(dialog.textContent).not.toContain("beta");
      expect(dialog.textContent).not.toContain("#null");
    });
  });

  describe("jira mode toggle", () => {
    /** The Brain checkbox renders as a role="checkbox" button, not a native input. */
    function jiraCheckbox(dialog: HTMLElement): HTMLButtonElement {
      const c = dialog.querySelector<HTMLButtonElement>(
        '#jira-mode[role="checkbox"]',
      );
      if (!c) throw new Error('"Jira Mode" checkbox not found');
      return c;
    }
    const isChecked = (c: HTMLButtonElement) =>
      c.getAttribute("aria-checked") === "true";

    it("renders in the Jira pane, defaults off, and persists a toggle", async () => {
      const { dialog, fixture } = await openSettings();
      const settings = TestBed.inject(AppSettings);
      await openPane(dialog, fixture, "Jira");
      fixture.detectChanges();

      expect(dialog.textContent).toContain("Jira Mode");
      expect(dialog.textContent).toContain(
        "Jira verbinden und Worklogs synchronisieren",
      );
      const box = jiraCheckbox(dialog);
      expect(isChecked(box)).toBe(false);
      expect(box.disabled).toBe(false);

      box.click();
      await flush();
      fixture.detectChanges();
      expect(settings.jiraMode()).toBe(true);
      expect(isChecked(jiraCheckbox(dialog))).toBe(true);
      expect(
        await exec.select("SELECT value FROM settings WHERE key = 'jiraMode'"),
      ).toEqual([{ value: "1" }]);

      box.click();
      await flush();
      fixture.detectChanges();
      expect(settings.jiraMode()).toBe(false);
      expect(
        await exec.select("SELECT value FROM settings WHERE key = 'jiraMode'"),
      ).toEqual([{ value: "0" }]);
    });

    it("is disabled while a session runs and snaps back on a click", async () => {
      const { dialog, fixture } = await openSettings();
      const settings = TestBed.inject(AppSettings);
      const timer = TestBed.inject(Timer);
      await openPane(dialog, fixture, "Jira");
      fixture.detectChanges();

      timer.start("running", [], null);
      await flush();
      fixture.detectChanges();

      expect(jiraCheckbox(dialog).disabled).toBe(true);
      jiraCheckbox(dialog).click(); // must be a no-op while running
      await flush();
      fixture.detectChanges();
      expect(settings.jiraMode()).toBe(false);
      expect(isChecked(jiraCheckbox(dialog))).toBe(false);

      await timer.stop();
      await flush();
      fixture.detectChanges();
      expect(jiraCheckbox(dialog).disabled).toBe(false);
      jiraCheckbox(dialog).click();
      await flush();
      fixture.detectChanges();
      expect(settings.jiraMode()).toBe(true);
    });
  });

  describe("jira connection pane", () => {
    function jiraModeToggle(dialog: HTMLElement): HTMLButtonElement {
      const c = dialog.querySelector<HTMLButtonElement>(
        '#jira-mode[role="checkbox"]',
      );
      if (!c) throw new Error('"Jira Mode" checkbox not found');
      return c;
    }

    function patInput(dialog: HTMLElement): HTMLInputElement {
      const i = dialog.querySelector<HTMLInputElement>(
        'input[aria-label="Jira Personal Access Token"]',
      );
      if (!i) throw new Error("PAT input not found");
      return i;
    }

    function baseInput(dialog: HTMLElement): HTMLInputElement {
      const i = dialog.querySelector<HTMLInputElement>(
        'input[aria-label="Jira Base URL"]',
      );
      if (!i) throw new Error("base URL input not found");
      return i;
    }

    /** Type the user's own instance into the (deliberately empty) base input. */
    function setBaseUrl(
      dialog: HTMLElement,
      fixture: { detectChanges(): void },
      value: string,
    ) {
      const input = baseInput(dialog);
      input.value = value;
      input.dispatchEvent(new Event("change"));
      fixture.detectChanges();
    }

    /** Open the dialog on the Jira pane with Jira Mode enabled. */
    async function openJiraPane(jira: unknown = defaultJiraStub()) {
      const { dialog, fixture } = await openSettings(jira);
      await openPane(dialog, fixture, "Jira");
      jiraModeToggle(dialog).click();
      await flush();
      fixture.detectChanges();
      return { dialog, fixture };
    }

    it("shows the PAT form with an empty base URL when not connected", async () => {
      const { dialog } = await openJiraPane();
      // No prefilled instance — a generic placeholder until the user types
      // their own (a company instance must not leak into other tenants).
      expect(baseInput(dialog).value).toBe("");
      expect(baseInput(dialog).placeholder).toBe("https://<your-jira-url>");
      expect(patInput(dialog).getAttribute("placeholder")).toBeNull();
      expect(patInput(dialog).type).toBe("password");
      expect(buttonIn(dialog, "Test connection")).toBeTruthy();
      expect(dialog.textContent).toContain("Personal Access Token");
      // the scope / keychain / revocation hints were removed — they gave
      // no actionable benefit and pushed the footer out of the dialog
      expect(dialog.textContent).not.toContain("browse projects");
      expect(dialog.textContent).not.toContain("macOS Keychain");
      expect(dialog.textContent).not.toContain("To fully revoke the token");
      expect(dialog.textContent).not.toContain("Connected");
    });

    it("enables Test connection only once a PAT is entered", async () => {
      const { dialog, fixture } = await openJiraPane();
      expect(buttonIn(dialog, "Test connection").disabled).toBe(true);

      const input = patInput(dialog);
      input.value = "pat-1234";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();
      expect(buttonIn(dialog, "Test connection").disabled).toBe(false);
    });

    it("a successful test stores the PAT via connect(), shows the user, and clears the token field", async () => {
      const stub = {
        ...defaultJiraStub(),
        connect: jest.fn().mockResolvedValue(jiraUserStub()),
      };
      const { dialog, fixture } = await openJiraPane(stub);

      const input = patInput(dialog);
      input.value = "pat-1234";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      setBaseUrl(dialog, fixture, "https://jira.example.com");

      buttonIn(dialog, "Test connection").click();
      await flush();
      await flush();
      fixture.detectChanges();

      expect(stub.connect).toHaveBeenCalledWith(
        "https://jira.example.com",
        "pat-1234",
      );
      expect(stub.getAvatar).toHaveBeenCalledWith("https://jira.example.com");
      expect(dialog.textContent).toContain("Doe, Jane");
      expect(dialog.textContent).toContain("Connected");
      expect(buttonIn(dialog, "Disconnect")).toBeTruthy();
      // the token is never echoed back into the UI
      expect(dialog.querySelector('input[type="password"]')).toBeNull();
    });

    it("a failing test shows the Rust error message and keeps the token", async () => {
      const stub = {
        ...defaultJiraStub(),
        connect: jest.fn().mockRejectedValue({
          kind: "invalidPat",
          message: "Invalid personal access token.",
        }),
      };
      const { dialog, fixture } = await openJiraPane(stub);

      const input = patInput(dialog);
      input.value = "wrong-pat";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      buttonIn(dialog, "Test connection").click();
      await flush();
      await flush();
      fixture.detectChanges();

      expect(dialog.textContent).toContain("Invalid personal access token.");
      expect(patInput(dialog).value).toBe("wrong-pat");
      expect(dialog.textContent).not.toContain("Connected");
    });

    it("maps a network failure to the network message", async () => {
      const stub = {
        ...defaultJiraStub(),
        connect: jest.fn().mockRejectedValue({
          kind: "network",
          message: "Could not reach the Jira instance.",
        }),
      };
      const { dialog, fixture } = await openJiraPane(stub);

      const input = patInput(dialog);
      input.value = "pat-1234";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      buttonIn(dialog, "Test connection").click();
      await flush();
      await flush();
      fixture.detectChanges();

      expect(dialog.textContent).toContain(
        "Could not reach the Jira instance.",
      );
    });

    it("shows the avatar when provided and falls back to initials when it fails to load", async () => {
      const stub = {
        ...defaultJiraStub(),
        connect: jest
          .fn()
          .mockResolvedValue(
            jiraUserStub({ avatarUrl: "https://x.jira.example/avatar" }),
          ),
      };
      const { dialog, fixture } = await openJiraPane(stub);

      const input = patInput(dialog);
      input.value = "pat-1234";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      buttonIn(dialog, "Test connection").click();
      await flush();
      await flush();
      fixture.detectChanges();

      const img = dialog.querySelector('img[alt="Jira avatar"]');
      expect(img).toBeTruthy();

      img!.dispatchEvent(new Event("error"));
      await flush();
      fixture.detectChanges();

      expect(dialog.querySelector('img[alt="Jira avatar"]')).toBeNull();
      const initial = dialog.querySelector('span[aria-hidden="true"]');
      expect(initial?.textContent?.trim()).toBe("D");
    });

    it("falls back to initials when the instance provides no avatar URL", async () => {
      const stub = {
        ...defaultJiraStub(),
        connect: jest.fn().mockResolvedValue(jiraUserStub({ avatarUrl: null })),
      };
      const { dialog, fixture } = await openJiraPane(stub);

      const input = patInput(dialog);
      input.value = "pat-1234";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      buttonIn(dialog, "Test connection").click();
      await flush();
      await flush();
      fixture.detectChanges();

      expect(dialog.querySelector('img[alt="Jira avatar"]')).toBeNull();
      const initial = dialog.querySelector('span[aria-hidden="true"]');
      expect(initial?.textContent?.trim()).toBe("D");
    });

    it("prefers the PAT-fetched avatar data URL over the direct avatarUrl", async () => {
      const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
      const stub = {
        ...defaultJiraStub(),
        connect: jest
          .fn()
          .mockResolvedValue(
            jiraUserStub({ avatarUrl: "https://x.jira.example/avatar" }),
          ),
        getAvatar: jest.fn().mockResolvedValue(dataUrl),
      };
      const { dialog, fixture } = await openJiraPane(stub);

      const input = patInput(dialog);
      input.value = "pat-1234";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      setBaseUrl(dialog, fixture, "https://jira.example.com");

      buttonIn(dialog, "Test connection").click();
      await flush();
      await flush();
      fixture.detectChanges();

      const img = dialog.querySelector('img[alt="Jira avatar"]');
      expect(img?.getAttribute("src")).toBe(dataUrl);
    });

    it("falls back to the direct avatarUrl when the PAT-fetched avatar fails", async () => {
      const stub = {
        ...defaultJiraStub(),
        connect: jest
          .fn()
          .mockResolvedValue(
            jiraUserStub({ avatarUrl: "https://x.jira.example/avatar" }),
          ),
        getAvatar: jest.fn().mockRejectedValue({
          kind: "network",
          message: "No connection",
        }),
      };
      const { dialog, fixture } = await openJiraPane(stub);

      const input = patInput(dialog);
      input.value = "pat-1234";
      input.dispatchEvent(new Event("input"));
      await flush();
      fixture.detectChanges();

      setBaseUrl(dialog, fixture, "https://jira.example.com");

      buttonIn(dialog, "Test connection").click();
      await flush();
      await flush();
      fixture.detectChanges();

      // Connection still succeeds; the session-less direct URL carries the
      // avatar (and may degrade to initials on its load error).
      expect(dialog.textContent).toContain("Doe, Jane");
      const img = dialog.querySelector('img[alt="Jira avatar"]');
      expect(img?.getAttribute("src")).toBe("https://x.jira.example/avatar");
    });

    it("restores the connected state from the keychain on open", async () => {
      // The saved base is what checkJiraConnection tests against once the
      // settings read has resolved — seed it before the dialog opens.
      await exec.transaction([
        {
          sql: "INSERT INTO settings (key, value) VALUES ('jiraBase', 'https://jira.example.com')",
        },
      ]);
      const stub = {
        ...defaultJiraStub(),
        patStatus: jest
          .fn()
          .mockResolvedValue({ connected: true, last4: "7890" }),
      };
      const { dialog, fixture } = await openSettings(stub);
      // Wait for the AppSettings DB read that checkJiraConnection is gated on.
      const settings = TestBed.inject(AppSettings);
      for (let i = 0; i < 10 && !settings.loaded(); i++) await flush();
      await openPane(dialog, fixture, "Jira");
      jiraModeToggle(dialog).click();
      await flush();
      fixture.detectChanges();

      expect(stub.testConnection).toHaveBeenCalledWith(
        "https://jira.example.com",
      );
      expect(dialog.textContent).toContain("Doe, Jane");
      expect(buttonIn(dialog, "Disconnect")).toBeTruthy();
    });

    it("disconnect removes the PAT and returns to the connect form", async () => {
      const stub = {
        ...defaultJiraStub(),
        patStatus: jest
          .fn()
          .mockResolvedValue({ connected: true, last4: "7890" }),
      };
      const { dialog, fixture } = await openSettings(stub);
      await openPane(dialog, fixture, "Jira");
      jiraModeToggle(dialog).click();
      await flush();
      fixture.detectChanges();

      // The full-width Disconnect action sits directly below the identity row
      expect(buttonIn(dialog, "Disconnect").className).toContain("w-full");

      buttonIn(dialog, "Disconnect").click();
      await flush();
      await flush();
      fixture.detectChanges();

      expect(stub.disconnect).toHaveBeenCalled();
      expect(patInput(dialog)).toBeTruthy();
      expect(dialog.textContent).not.toContain("Connected");
    });

    it("persists a changed base URL", async () => {
      const { dialog, fixture } = await openJiraPane();
      const settings = TestBed.inject(AppSettings);

      const input = baseInput(dialog);
      input.value = "https://other.atlassian.net";
      input.dispatchEvent(new Event("change"));
      await flush();
      fixture.detectChanges();

      expect(settings.jiraBase()).toBe("https://other.atlassian.net");
      expect(
        await exec.select("SELECT value FROM settings WHERE key = 'jiraBase'"),
      ).toEqual([{ value: "https://other.atlassian.net" }]);
    });
  });

  it("opens with the current settings (system by default)", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();
    await openPane(dialog, fixture, "Appearance");
    expect(themeRadio(dialog, "System").getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("picks a theme, persists it, and applies it", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();
    await openPane(dialog, fixture, "Appearance");

    themeRadio(dialog, "Dark").click();
    await flush();
    fixture.detectChanges();

    expect(themeRadio(dialog, "Dark").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(document.documentElement.classList).toContain("dark");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'theme'"),
    ).toEqual([{ value: "dark" }]);
  });

  it("picks an accent, applies it to the root, and persists it", async () => {
    const { dialog, fixture } = await openSettings();
    await flush();
    fixture.detectChanges();
    await openPane(dialog, fixture, "Appearance");

    const card = accentCard(dialog, "Sky");
    expect(card.getAttribute("aria-pressed")).toBe("false");
    card.click();
    await flush();
    fixture.detectChanges();

    expect(document.documentElement.dataset["accent"]).toBe("sky");
    expect(accentCard(dialog, "Sky").getAttribute("aria-pressed")).toBe("true");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'accent'"),
    ).toEqual([{ value: "sky" }]);
  });

  it("shows the Data pane with caption and both buttons", async () => {
    const { dialog, fixture } = await openSettings();
    await openPane(dialog, fixture, "Data");
    expect(dialog.textContent).toContain("Data");
    expect(dialog.textContent).toContain("CSV in and out of your time entries");
    const labels = [...dialog.querySelectorAll("button")].map((b) =>
      b.textContent?.trim(),
    );
    expect(labels).toContain("Export");
    expect(labels).toContain("Import");
  });

  it("export triggers a CSV download with the Localtimer format", async () => {
    await exec.execute(
      "INSERT INTO projects (name, color) VALUES ('web/frontend', '#3b82f6')",
    );
    await exec.execute(
      "INSERT INTO tags (label, color) VALUES ('billing', '#8b5cf6')",
    );
    await exec.select(
      "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES ('chore | fix, \"docs\"', '2026-10-02T08:30:15+02:00', 5622, 1) RETURNING id",
    );
    await exec.execute(
      "INSERT INTO entry_tags (entry_id, tag_id) VALUES (1, 1)",
    );

    let captured: Blob | null = null;
    const urlProto = URL as unknown as Record<string, unknown>;
    urlProto.createObjectURL = (b: Blob) => {
      captured = b;
      return "blob:mock";
    };
    urlProto.revokeObjectURL = () => {
      return;
    };
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {
        return;
      });

    const { dialog, fixture } = await openSettings();
    await openPane(dialog, fixture, "Data");
    await expectExportEnabled(dialog, fixture);

    exportBtnFrom(dialog).click();
    await flush();
    fixture.detectChanges();
    await flush();

    expect(captured).not.toBeNull();
    const text = await captured!.text();
    const rows = parseCsv(text).rows;
    expect(rows[0].join(",")).toBe(
      "id,description,project,start,end,duration,tags,jira_key",
    );
    expect(rows[1][1]).toBe('chore | fix, "docs"');
    expect(rows[1][2]).toBe("web/frontend");
    expect(rows[1][3]).toBe("2026-10-02T08:30:15+02:00");
    expect(rows[1][5]).toBe("5622");
    expect(rows[1][6]).toBe("billing");
    clickSpy.mockRestore();
  });

  it("in Tauri, export opens a save dialog, writes the CSV, and remembers the directory", async () => {
    (window as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    localStorage.setItem("localtimer.lastExportDir", "/exports");
    (invoke as jest.Mock).mockImplementation(
      (cmd: string, args: { defaultPath: string }) =>
        cmd === "app_meta"
          ? Promise.resolve({
              version: "0.1.0",
              build: null,
              build_date: null,
              commit: null,
            })
          : Promise.resolve(args.defaultPath),
    );

    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('worked', '2026-10-02T08:30:15+02:00', 60)",
    );

    const { dialog, fixture } = await openSettings();
    await openPane(dialog, fixture, "Data");
    await expectExportEnabled(dialog, fixture);

    exportBtnFrom(dialog).click();

    const t0 = Date.now();
    while (
      !(invoke as jest.Mock).mock.calls.some((c) => c[0] === "export_csv")
    ) {
      if (Date.now() - t0 > 2000) {
        throw new Error("export_csv never invoked");
      }
      await flush();
    }
    fixture.detectChanges();

    const exportCall = (invoke as jest.Mock).mock.calls.find(
      (c) => c[0] === "export_csv",
    ) as [string, { content: string; defaultPath: string }];
    const [cmd, args] = exportCall;
    expect(cmd).toBe("export_csv");
    expect(args.defaultPath).toMatch(
      /^\/exports\/localtimer-\d{4}-\d{2}-\d{2}-\d{6}\.csv$/,
    );
    expect(parseCsv(args.content).rows[0].join(",")).toBe(
      "id,description,project,start,end,duration,tags,jira_key",
    );
    expect(localStorage.getItem("localtimer.lastExportDir")).toBe("/exports");
  });

  it("disables Export while the database is empty, and enables it once entries exist", async () => {
    const { dialog, fixture } = await openSettings();
    await openPane(dialog, fixture, "Data");
    const store = TestBed.inject(TimeStore);
    await store.refresh();
    await flush();
    fixture.detectChanges();
    expect(exportBtnFrom(dialog).disabled).toBe(true);

    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES ('worked', '2026-10-02T08:30:15+02:00', 60)",
    );
    await store.refresh();
    await flush();
    fixture.detectChanges();
    expect(exportBtnFrom(dialog).disabled).toBe(false);
  });

  it("import feeds a picked Toggl CSV into the database and bumps the list", async () => {
    const { dialog, fixture } = await openSettings();
    const store = TestBed.inject(TimeStore);

    const input = dialog.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    const file = new File([TOGGL_SAMPLE], "toggl.csv", {
      type: "text/csv",
    });
    Object.defineProperty(input, "files", { value: [file] });
    input.dispatchEvent(new Event("change"));
    await flush();
    await flush();
    fixture.detectChanges();
    await flush();

    expect(await exec.select("SELECT COUNT(*) AS c FROM time_entries")).toEqual(
      [{ c: 3 }],
    );
    expect(
      (await exec.select("SELECT name FROM projects ORDER BY name")).map(
        (r) => r.name,
      ),
    ).toEqual(["cloud/ops", "web/frontend"]);
    expect(store.entries()).toHaveLength(3); // the store reloaded with the imported entries
  });

  it("a file over the 10 MiB cap is rejected before its content is read: toast, nothing imported", async () => {
    const { dialog, fixture } = await openSettings();
    const input = dialog.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const file = new File([TOGGL_SAMPLE], "big.csv", { type: "text/csv" });
    Object.defineProperty(file, "size", { value: 11 * 1024 * 1024 });
    const textSpy = jest.fn(() => Promise.resolve(""));
    // An own property shadows jsdom's Blob.prototype.text (spyOn can't replace it)
    Object.defineProperty(file, "text", { value: textSpy });
    const csv = TestBed.inject(CsvService);
    const importTextSpy = jest.spyOn(csv, "importText").mockResolvedValue({
      imported: 0,
      skipped: 0,
      fixed: 0,
      cancelled: false,
    });
    Object.defineProperty(input, "files", { value: [file] });
    input.dispatchEvent(new Event("change"));
    await flush();
    await flush();
    fixture.detectChanges();

    expect(textSpy).not.toHaveBeenCalled();
    expect(importTextSpy).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Import aborted — file is over the 10 MiB cap",
    );
    const rows = await exec.select<{ c: number }>(
      "SELECT COUNT(*) AS c FROM time_entries",
    );
    expect(rows).toEqual([{ c: 0 }]);
    await openPane(dialog, fixture, "Data");
    const importBtn = [...dialog.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Import",
    );
    expect(importBtn?.disabled).toBe(false); // importing() is back to false
  });

  // The current 13-column Toggl export (User first, BOM) with one row whose
  // time and duration need fixing. All values fabricated.
  const TOGGL_BAD_SAMPLE =
    "\uFEFFUser,Email,Client,Project,Task,Description,Billable,Start date,Start time,End date,End time,Duration,Tags\r\n" +
    '"test","test@example.com","","web/frontend","","chore | fix, docs, review","No","2026-09-28","07:00:50","2026-09-28","08:30:13","01:29:23",""\r\n' +
    '"test","test@example.com","","web/frontend","","draft spec","No","2026-02-10","10:30","2026-02-10","12:00:00","1:30","docs;planning"';

  async function pickFile(dialog: HTMLElement, text: string, name: string) {
    const input = dialog.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const file = new File([text], name, { type: "text/csv" });
    Object.defineProperty(input, "files", { value: [file] });
    input.dispatchEvent(new Event("change"));
  }

  it("a bad row opens the issue dialog: live errors, auto-fix, then continue", async () => {
    const { dialog, fixture } = await openSettings();
    await pickFile(dialog, TOGGL_BAD_SAMPLE, "toggl-2025.csv");
    await flush();
    await flush();
    fixture.detectChanges();

    const issue = await waitFor(() => {
      const el = topDialogRoot();
      buttonIn(el, "Auto-Fix");
      return el;
    });
    expect(issue.textContent).toContain("Fix row 2");
    expect(issue.textContent).toMatch(/line 3/);
    expect(issue.textContent).toContain("toggl-2025.csv");

    const inputs = [...issue.querySelectorAll("input")].filter(
      (i) => (i as HTMLInputElement).type !== "file",
    ) as HTMLInputElement[];
    expect(inputs).toHaveLength(13);
    expect(inputs[8].value).toBe("10:30"); // Start time
    expect(inputs[11].value).toBe("1:30"); // Duration
    expect(issue.textContent).toContain("HH:MM:SS"); // the validation errors

    const cont = buttonIn(issue, "Continue");
    expect(cont.disabled).toBe(true);

    buttonIn(issue, "Auto-Fix").click();
    await flush();
    fixture.detectChanges();
    expect(inputs[8].value).toBe("10:30:00");
    expect(inputs[11].value).toBe("1:30:00");
    expect(cont.disabled).toBe(false);
    expect(issue.textContent).not.toContain("HH:MM:SS");

    cont.click();
    await flush();
    await flush();
    fixture.detectChanges();
    await flush();

    expect(await exec.select("SELECT COUNT(*) AS c FROM time_entries")).toEqual(
      [{ c: 2 }],
    );
    const rows = (await exec.select(
      `SELECT e.description, e.started_at, e.duration,
              COALESCE((SELECT group_concat(t.tag_id) FROM entry_tags t WHERE t.entry_id = e.id), '') AS tag_ids
       FROM time_entries e ORDER BY e.duration`,
    )) as unknown as Record<string, string>[];
    expect(rows[0].description).toBe("chore | fix, docs, review");
    expect(Number(rows[0].duration)).toBe(5363);
    expect(rows[1].description).toBe("draft spec");
    expect(rows[1].started_at.startsWith("2026-02-10T10:30:00")).toBe(true);
    expect(Number(rows[1].duration)).toBe(5400);
    expect(rows[1].tag_ids).toBe("1,2");
    expect(
      (await exec.select("SELECT label FROM tags ORDER BY label")).map(
        (r) => r.label,
      ),
    ).toEqual(["docs", "planning"]);
  });

  it("skipping the row in the issue dialog discards only that row", async () => {
    const { dialog } = await openSettings();
    await pickFile(dialog, TOGGL_BAD_SAMPLE, "toggl-2025.csv");
    await flush();
    await flush();
    const issue = await waitFor(() => {
      const el = topDialogRoot();
      buttonIn(el, "Auto-Fix");
      return el;
    });
    buttonIn(issue, "Skip row").click();
    await flush();
    await flush();
    await flush();

    const rows = (await exec.select(
      "SELECT description FROM time_entries",
    )) as unknown as { description: string }[];
    expect(rows.map((r) => r.description)).toEqual([
      "chore | fix, docs, review",
    ]);
  });

  it("pressing Escape cancels the rest of the import, keeping what was imported", async () => {
    const { dialog } = await openSettings();
    await pickFile(dialog, TOGGL_BAD_SAMPLE, "toggl-2025.csv");
    await flush();
    await flush();
    const issue = await waitFor(() => {
      const el = topDialogRoot();
      buttonIn(el, "Auto-Fix");
      return el;
    });
    issue.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await flush();
    await flush();
    await flush();

    // row 1 imported before the bad row; the import stopped at the cancel
    const rows = (await exec.select(
      "SELECT description FROM time_entries",
    )) as unknown as { description: string }[];
    expect(rows.map((r) => r.description)).toEqual([
      "chore | fix, docs, review",
    ]);
  });
});
