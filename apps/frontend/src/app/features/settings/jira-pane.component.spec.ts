import { TestBed } from "@angular/core/testing";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { buttonIn } from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../../data/executor";
import { JiraService } from "../../../data/jira.service";
import { Timer } from "../timer/timer";
import { AppSettings } from "./app-settings";
import { JiraConnection } from "./jira-connection";
import { JiraPane } from "./jira-pane.component";
import { JiraProtocolDialog } from "./jira-protocol-dialog.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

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
    connect: jest.fn(),
    disconnect: jest.fn().mockResolvedValue(undefined),
    getAvatar: jest.fn().mockResolvedValue(null),
  };
}

describe("JiraPane", () => {
  let exec: NodeSqliteExecutor;

  /** The pane inherits JiraConnection from the dialog's providers.
   *  `waitForLoaded` renders only once the settings read has resolved — the
   *  keychain check is gated on it. */
  async function renderPane(
    jira: unknown = defaultJiraStub(),
    waitForLoaded = false,
  ) {
    const open = jest.fn();
    await TestBed.configureTestingModule({
      imports: [JiraPane],
      providers: [
        JiraConnection,
        { provide: EXECUTOR, useValue: exec },
        { provide: JiraService, useValue: jira },
        { provide: HlmDialogService, useValue: { open } },
      ],
    }).compileComponents();
    if (waitForLoaded) {
      const settings = TestBed.inject(AppSettings);
      for (let i = 0; i < 10 && !settings.loaded(); i++) await flush();
    }
    const fixture = TestBed.createComponent(JiraPane);
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, fixture, open };
  }

  function modeToggle(el: HTMLElement): HTMLButtonElement {
    const c = el.querySelector<HTMLButtonElement>(
      '#jira-mode[role="checkbox"]',
    );
    if (!c) throw new Error('"Jira Mode" checkbox not found');
    return c;
  }
  const isChecked = (c: HTMLButtonElement) =>
    c.getAttribute("aria-checked") === "true";

  function patInput(el: HTMLElement): HTMLInputElement {
    const i = el.querySelector<HTMLInputElement>(
      'input[aria-label="Jira Personal Access Token"]',
    );
    if (!i) throw new Error("PAT input not found");
    return i;
  }

  function baseInput(el: HTMLElement): HTMLInputElement {
    const i = el.querySelector<HTMLInputElement>(
      'input[aria-label="Jira Base URL"]',
    );
    if (!i) throw new Error("base URL input not found");
    return i;
  }

  function setBaseUrl(
    el: HTMLElement,
    fixture: { detectChanges(): void },
    value: string,
  ) {
    const input = baseInput(el);
    input.value = value;
    input.dispatchEvent(new Event("change"));
    fixture.detectChanges();
  }

  /** Enable Jira Mode and return the connection form. */
  async function openConnectionForm(jira: unknown = defaultJiraStub()) {
    const rendered = await renderPane(jira);
    modeToggle(rendered.el).click();
    await flush();
    rendered.fixture.detectChanges();
    return rendered;
  }

  /** Type a PAT and press "Test connection". */
  async function testPat(
    el: HTMLElement,
    fixture: { detectChanges(): void },
    pat: string,
  ) {
    const input = patInput(el);
    input.value = pat;
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    buttonIn(el, "Test connection").click();
    await flush();
    await flush();
    fixture.detectChanges();
  }

  beforeEach(() => {
    exec = new NodeSqliteExecutor();
  });

  it("renders the mode toggle and its explanation", async () => {
    const { el } = await renderPane();
    expect(el.textContent).toContain("Jira Mode");
    expect(el.textContent).toContain(
      "Connect Jira and sync worklogs",
    );
    expect(isChecked(modeToggle(el))).toBe(false);
    expect(modeToggle(el).disabled).toBe(false);
  });

  it("persists a mode toggle", async () => {
    const { el, fixture } = await renderPane();
    const settings = TestBed.inject(AppSettings);

    modeToggle(el).click();
    await flush();
    fixture.detectChanges();
    expect(settings.jiraMode()).toBe(true);
    expect(isChecked(modeToggle(el))).toBe(true);
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'jiraMode'"),
    ).toEqual([{ value: "1" }]);

    modeToggle(el).click();
    await flush();
    fixture.detectChanges();
    expect(settings.jiraMode()).toBe(false);
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'jiraMode'"),
    ).toEqual([{ value: "0" }]);
  });

  it("is disabled while a session runs and snaps back on a click", async () => {
    const { el, fixture } = await renderPane();
    const settings = TestBed.inject(AppSettings);
    const timer = TestBed.inject(Timer);

    timer.start("running", [], null);
    await flush();
    fixture.detectChanges();

    expect(modeToggle(el).disabled).toBe(true);
    modeToggle(el).click(); // must be a no-op while running
    await flush();
    fixture.detectChanges();
    expect(settings.jiraMode()).toBe(false);
    expect(isChecked(modeToggle(el))).toBe(false);

    await timer.stop();
    await flush();
    fixture.detectChanges();
    expect(modeToggle(el).disabled).toBe(false);
    modeToggle(el).click();
    await flush();
    fixture.detectChanges();
    expect(settings.jiraMode()).toBe(true);
  });

  it("shows the PAT form with an empty base URL when not connected", async () => {
    const { el } = await openConnectionForm();
    // No prefilled instance — a generic placeholder until the user types
    // their own (a company instance must not leak into other tenants).
    expect(baseInput(el).value).toBe("");
    expect(baseInput(el).placeholder).toBe("https://<your-jira-url>");
    expect(patInput(el).getAttribute("placeholder")).toBeNull();
    expect(patInput(el).type).toBe("password");
    expect(buttonIn(el, "Test connection")).toBeTruthy();
    expect(el.textContent).toContain("Personal Access Token");
    // the scope / keychain / revocation hints were removed — they gave
    // no actionable benefit and pushed the footer out of the dialog
    expect(el.textContent).not.toContain("browse projects");
    expect(el.textContent).not.toContain("macOS Keychain");
    expect(el.textContent).not.toContain("To fully revoke the token");
    expect(el.textContent).not.toContain("Connected");
  });

  it("enables Test connection only once a PAT is entered", async () => {
    const { el, fixture } = await openConnectionForm();
    expect(buttonIn(el, "Test connection").disabled).toBe(true);

    const input = patInput(el);
    input.value = "pat-1234";
    input.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();
    expect(buttonIn(el, "Test connection").disabled).toBe(false);
  });

  it("persists a changed base URL", async () => {
    const { el, fixture } = await openConnectionForm();
    const settings = TestBed.inject(AppSettings);

    setBaseUrl(el, fixture, "https://other.atlassian.net");

    expect(settings.jiraBase()).toBe("https://other.atlassian.net");
    expect(
      await exec.select("SELECT value FROM settings WHERE key = 'jiraBase'"),
    ).toEqual([{ value: "https://other.atlassian.net" }]);
  });

  it("a successful test shows the user and clears the token field", async () => {
    const stub = {
      ...defaultJiraStub(),
      connect: jest.fn().mockResolvedValue(jiraUserStub()),
    };
    const { el, fixture } = await openConnectionForm(stub);

    await testPat(el, fixture, "pat-1234");

    expect(stub.connect).toHaveBeenCalledWith("pat-1234");
    expect(stub.getAvatar).toHaveBeenCalledWith();
    expect(el.textContent).toContain("Doe, Jane");
    expect(el.textContent).toContain("Connected");
    expect(buttonIn(el, "Disconnect")).toBeTruthy();
    // the token is never echoed back into the UI
    expect(el.querySelector('input[type="password"]')).toBeNull();
  });

  it("a failing test shows the Rust error message and keeps the token", async () => {
    const stub = {
      ...defaultJiraStub(),
      connect: jest.fn().mockRejectedValue({
        kind: "invalidPat",
        message: "Invalid personal access token.",
      }),
    };
    const { el, fixture } = await openConnectionForm(stub);

    await testPat(el, fixture, "wrong-pat");

    expect(el.textContent).toContain("Invalid personal access token.");
    expect(patInput(el).value).toBe("wrong-pat");
    expect(el.textContent).not.toContain("Connected");
  });

  it("maps a network failure to the network message", async () => {
    const stub = {
      ...defaultJiraStub(),
      connect: jest.fn().mockRejectedValue({
        kind: "network",
        message: "Could not reach the Jira instance.",
      }),
    };
    const { el, fixture } = await openConnectionForm(stub);

    await testPat(el, fixture, "pat-1234");

    expect(el.textContent).toContain("Could not reach the Jira instance.");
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
    const { el, fixture } = await openConnectionForm(stub);

    await testPat(el, fixture, "pat-1234");

    const img = el.querySelector('img[alt="Jira avatar"]');
    expect(img).toBeTruthy();

    img!.dispatchEvent(new Event("error"));
    await flush();
    fixture.detectChanges();

    expect(el.querySelector('img[alt="Jira avatar"]')).toBeNull();
    const initial = el.querySelector('span[aria-hidden="true"]');
    expect(initial?.textContent?.trim()).toBe("D");
  });

  it("falls back to initials when the instance provides no avatar URL", async () => {
    const stub = {
      ...defaultJiraStub(),
      connect: jest.fn().mockResolvedValue(jiraUserStub({ avatarUrl: null })),
    };
    const { el, fixture } = await openConnectionForm(stub);

    await testPat(el, fixture, "pat-1234");

    expect(el.querySelector('img[alt="Jira avatar"]')).toBeNull();
    const initial = el.querySelector('span[aria-hidden="true"]');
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
    const { el, fixture } = await openConnectionForm(stub);

    await testPat(el, fixture, "pat-1234");
    setBaseUrl(el, fixture, "https://jira.example.com");

    const img = el.querySelector('img[alt="Jira avatar"]');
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
    const { el, fixture } = await openConnectionForm(stub);

    await testPat(el, fixture, "pat-1234");

    // Connection still succeeds; the session-less direct URL carries the
    // avatar (and may degrade to initials on its load error).
    expect(el.textContent).toContain("Doe, Jane");
    const img = el.querySelector('img[alt="Jira avatar"]');
    expect(img?.getAttribute("src")).toBe("https://x.jira.example/avatar");
  });

  it("restores the connected state from the keychain on open", async () => {
    // The saved base is what checkJiraConnection tests against once the
    // settings read has resolved — seed it before the pane renders.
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
    const { el, fixture } = await renderPane(stub, true);
    modeToggle(el).click();
    await flush();
    fixture.detectChanges();

    expect(stub.testConnection).toHaveBeenCalledWith();
    expect(el.textContent).toContain("Doe, Jane");
    expect(buttonIn(el, "Disconnect")).toBeTruthy();
  });

  it("disconnect removes the PAT and returns to the connect form", async () => {
    const stub = {
      ...defaultJiraStub(),
      patStatus: jest
        .fn()
        .mockResolvedValue({ connected: true, last4: "7890" }),
    };
    const { el, fixture } = await renderPane(stub, true);
    modeToggle(el).click();
    await flush();
    fixture.detectChanges();

    // The full-width Disconnect action sits directly below the identity row
    expect(buttonIn(el, "Disconnect").className).toContain("w-full");

    buttonIn(el, "Disconnect").click();
    await flush();
    await flush();
    fixture.detectChanges();

    expect(stub.disconnect).toHaveBeenCalled();
    expect(patInput(el)).toBeTruthy();
    expect(el.textContent).not.toContain("Connected");
  });

  it("opens the Jira-Protokoll dialog from the Jira section", async () {
    const { el, open } = await openConnectionForm();
    buttonIn(el, "Jira-Protokoll anzeigen").click();
    expect(open).toHaveBeenCalledWith(JiraProtocolDialog, expect.anything());
  });
});
