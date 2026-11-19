import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import {
  JiraService,
  type SearchIssue,
} from "../../../data/jira.service";
import { AppSettings } from "../settings/app-settings";
import { SettingsDialog } from "../settings/settings-dialog.component";
import { Timer } from "./timer";
import { JiraAssignedDialog } from "./jira-assigned-dialog.component";

const flush = () => new Promise((r) => setTimeout(r, 0));

function issue(over: Partial<SearchIssue> = {}): SearchIssue {
  return {
    key: "TPROJ-1",
    summary: "Fix the thing",
    status: "In Progress",
    created: "2026-01-01T00:00:00.000+0000",
    updated: "2026-01-05T08:00:00.000+0000",
    issueType: "Task",
    projectKey: "TPROJ",
    projectName: "Timer",
    ...over,
  };
}

function host(
  opts: {
    connected?: boolean;
    issues?: SearchIssue[];
    issuesReject?: unknown;
    running?: boolean;
  } = {},
) {
  const close = jest.fn();
  const open = jest.fn();
  const setJiraKey = jest.fn();
  const start = jest.fn();
  const running = signal(opts.running ?? false);
  const refreshAssignedIssues = jest.fn<() => Promise<SearchIssue[]>>();
  if (opts.issuesReject !== undefined) {
    refreshAssignedIssues.mockImplementation(
      () => Promise.reject(opts.issuesReject as unknown),
    );
  } else {
    refreshAssignedIssues.mockImplementation(
      () => Promise.resolve(opts.issues ?? []),
    );
  }
  const patStatus = jest.fn().mockResolvedValue({
    connected: opts.connected ?? true,
    last4: null,
  });
  TestBed.configureTestingModule({
    imports: [JiraAssignedDialog],
    providers: [
      { provide: BrnDialogRef, useValue: { close } },
      { provide: HlmDialogService, useValue: { open } },
      { provide: JiraService, useValue: { patStatus, refreshAssignedIssues } },
      {
        provide: AppSettings,
        useValue: { jiraBase: signal("https://jira.example.com") },
      },
      { provide: Timer, useValue: { running, setJiraKey, start } },
    ],
  });
  const fixture = TestBed.createComponent(JiraAssignedDialog);
  fixture.detectChanges();
  return {
    fixture,
    el: fixture.nativeElement as HTMLElement,
    close,
    open,
    setJiraKey,
    start,
    refreshAssignedIssues,
    patStatus,
  };
}

function rowKeys(el: HTMLElement): string[] {
  return [...el.querySelectorAll("tbody tr")].map(
    (tr) =>
      tr
        .querySelector('button[aria-label^="Select "]')
        ?.getAttribute("aria-label")
        ?.replace("Select ", "") ?? "",
  );
}

function buttonByLabel(el: HTMLElement, label: string): HTMLButtonElement {
  const found = el.querySelector(`button[aria-label="${label}"]`);
  if (!found) throw new Error(`no button "${label}" in: ${el.innerHTML}`);
  return found as HTMLButtonElement;
}

function setFilter(
  el: HTMLElement,
  fixture: { detectChanges(): void },
  value: string,
): void {
  const input = el.querySelector('input[aria-label="Filter tickets"]');
  if (!input) throw new Error("no filter input");
  (input as HTMLInputElement).value = value;
  input.dispatchEvent(new Event("input"));
  fixture.detectChanges();
}

describe("JiraAssignedDialog", () => {
  it("shows the connect CTA instead of the list without a PAT", async () => {
    const { el, close, open, refreshAssignedIssues, patStatus } = await host({
      connected: false,
    });
    await flush();
    expect(patStatus).toHaveBeenCalled();
    expect(refreshAssignedIssues).not.toHaveBeenCalled();
    expect(el.textContent).toContain("Jira verbinden");
    expect(el.querySelectorAll("tbody tr").length).toBe(0);

    // The CTA closes this dialog and opens the Jira settings.
    const cta = [...el.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Jira verbinden",
    ) as HTMLButtonElement;
    cta.click();
    expect(close).toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(SettingsDialog, {
      contentClass: "sm:w-[32.5rem] sm:max-w-[32.5rem]",
    });
  });

  it("loads on open, shows the columns, and defaults to updated DESC", async () => {
    const { el } = await host({
      issues: [
        issue({ key: "TPROJ-1", updated: "2026-01-03T00:00:00.000+0000" }),
        issue({ key: "TPROJ-2", updated: "2026-01-05T00:00:00.000+0000" }),
        issue({ key: "TPROJ-3", updated: "2026-01-04T00:00:00.000+0000" }),
      ],
    });
    await flush();
    expect(rowKeys(el)).toEqual(["TPROJ-2", "TPROJ-3", "TPROJ-1"]);
    const headers = [...el.querySelectorAll("thead button")].map(
      (b) => (b as HTMLButtonElement).textContent?.trim(),
    );
    expect(headers).toEqual([
      "Key",
      "Summary",
      "Status",
      "Project",
      "IssueType",
      "Updated",
    ]);
    // created is not a column
    expect(el.textContent).not.toContain("2026-01-01");
    // the active column carries the direction arrow + aria-sort
    const updated = buttonByLabel(el, "Sort by Updated");
    expect(updated.querySelector("ng-icon")).toBeTruthy();
    expect(
      updated.closest("th")?.getAttribute("aria-sort"),
    ).toBe("descending");
  });

  it("toggles ASC/DESC per column on header click", async () => {
    const { fixture, el } = await host({
      issues: [
        issue({ key: "TPROJ-2" }),
        issue({ key: "TPROJ-1" }),
      ],
    });
    await flush();
    const key = buttonByLabel(el, "Sort by Key");
    key.click();
    fixture.detectChanges();
    expect(rowKeys(el)).toEqual(["TPROJ-1", "TPROJ-2"]);
    expect(key.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    key.click();
    fixture.detectChanges();
    expect(rowKeys(el)).toEqual(["TPROJ-2", "TPROJ-1"]);
    expect(key.closest("th")?.getAttribute("aria-sort")).toBe("descending");
  });

  it("filters live, case-insensitive, over all columns", async () => {
    const { fixture, el } = await host({
      issues: [
        issue({
          key: "TPROJ-1",
          summary: "Fix the thing",
          projectName: "Timer",
        }),
        issue({
          key: "OTHER-9",
          summary: "Unrelated",
          status: "Done",
          issueType: "Bug",
          projectName: "Mobile",
        }),
      ],
    });
    await flush();
    // by key, case-insensitive
    setFilter(el, fixture, "tproj-1");
    expect(rowKeys(el)).toEqual(["TPROJ-1"]);
    // by status (a non-key column)
    setFilter(el, fixture, "done");
    expect(rowKeys(el)).toEqual(["OTHER-9"]);
    // no match
    setFilter(el, fixture, "zzz");
    expect(rowKeys(el)).toEqual([]);
    expect(el.textContent).toContain('Keine Treffer für "zzz"');
  });

  it("picking a row sets the key, starts the timer, and closes (idle)", async () => {
    const { el, close, setJiraKey, start } = await host({
      issues: [issue({ key: "TPROJ-1" })],
    });
    await flush();
    expect(rowKeys(el)).toEqual(["TPROJ-1"]);
    el.querySelector("tbody tr")?.click();
    expect(setJiraKey).toHaveBeenCalledWith("TPROJ-1");
    expect(start).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it("picking a row with a RUNNING timer only sets the key (no restart)", async () => {
    const { el, close, setJiraKey, start } = await host({
      issues: [issue({ key: "TPROJ-7" })],
      running: true,
    });
    await flush();
    el.querySelector("tbody tr")?.click();
    expect(setJiraKey).toHaveBeenCalledWith("TPROJ-7");
    expect(start).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it("shows the token-free error message with a retry button", async () => {
    const { fixture, el, refreshAssignedIssues } = await host({
      issuesReject: {
        kind: "invalidPat",
        message: "Personal access token invalid",
      },
    });
    await flush();
    expect(el.textContent).toContain("Personal access token invalid");
    expect(el.querySelectorAll("tbody tr").length).toBe(0);
    refreshAssignedIssues.mockImplementation(
      () => Promise.resolve([issue({ key: "TPROJ-1" })]),
    );
    const retry = [...el.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Erneut versuchen",
    ) as HTMLButtonElement;
    retry.click();
    await flush();
    fixture.detectChanges();
    expect(refreshAssignedIssues).toHaveBeenCalledTimes(2);
    expect(rowKeys(el)).toEqual(["TPROJ-1"]);
  });

  it("shows the empty state and keeps Refresh available for total: 0", async () => {
    const { el } = await host({ issues: [] });
    await flush();
    expect(el.textContent).toContain("Keine zugewiesenen Tickets.");
    const refresh = [...el.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Refresh",
    ) as HTMLButtonElement;
    expect(refresh.disabled).toBe(false);
  });
});
