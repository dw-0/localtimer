import { TestBed } from "@angular/core/testing";
import { invoke } from "@tauri-apps/api/core";
import { dialogRoot } from "../../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../../data/executor";
import { JiraService } from "../../../data/jira.service";
import { TimerHeader } from "../timer/timer-header.component";

jest.mock("@tauri-apps/api/core", () => ({ invoke: jest.fn() }));

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("SettingsDialog (from the header)", () => {
  let exec: NodeSqliteExecutor;

  function defaultJiraStub() {
    return {
      patStatus: jest.fn().mockResolvedValue({ connected: false, last4: null }),
      testConnection: jest.fn().mockResolvedValue({ displayName: "Doe, Jane" }),
      connect: jest.fn(),
      disconnect: jest.fn().mockResolvedValue(undefined),
      getAvatar: jest.fn().mockResolvedValue(null),
    };
  }

  /** Opens the dialog the way the header button does. */
  async function openSettings(
    jira: unknown = defaultJiraStub(),
    context?: { pane?: string },
  ) {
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

  beforeEach(() => {
    exec = new NodeSqliteExecutor();
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset["accent"];
  });

  afterEach(() => {
    delete (window as Record<string, unknown>).__TAURI_INTERNALS__;
    (invoke as jest.Mock).mockReset();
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

  it("renders every section in the navigation", async () => {
    const { dialog } = await openSettings();
    const labels = [
      ...dialog.querySelectorAll('nav[aria-label="Settings sections"] button'),
    ].map((b) => b.textContent?.trim());
    expect(labels).toEqual(["Timeline", "Appearance", "Data", "Jira", "About"]);
  });

  it("checks the Jira keychain at most once across pane switches", async () => {
    const stub = defaultJiraStub();
    const { dialog, fixture } = await openSettings(stub);
    await openPane(dialog, fixture, "Jira");
    await flush();
    await openPane(dialog, fixture, "Timeline");
    await openPane(dialog, fixture, "Jira");
    await flush();
    fixture.detectChanges();

    expect(stub.patStatus).toHaveBeenCalledTimes(1);
  });

  it("closes on Done", async () => {
    const { dialog, fixture } = await openSettings();
    const done = [...dialog.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Done",
    )!;
    done.click();
    await flush();
    fixture.detectChanges();
    await flush();
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  });
});
