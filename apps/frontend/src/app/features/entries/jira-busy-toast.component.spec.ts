import { signal, type Signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { JiraBusyToast } from "./jira-busy-toast.component";
import { JiraSyncService } from "./jira-sync.service";
import type { JiraBusyState } from "./worklog-unit.service";

jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

describe("JiraBusyToast (option B progress toast)", () => {
  let busy: Signal<JiraBusyState>;
  let el: HTMLElement;
  let fixture: { detectChanges: () => void };

  const patch = (p: Partial<JiraBusyState>) =>
    busy.update((b) => ({ ...b, ...p }));

  beforeEach(async () => {
    busy = signal<JiraBusyState>({
      running: false,
      done: 0,
      total: 0,
      issueKey: null,
      action: null,
    });
    // The component only reads `jiraBusy` from the service — provide a
    // stand-in carrying the same signal.
    await TestBed.configureTestingModule({
      imports: [JiraBusyToast],
      providers: [{ provide: JiraSyncService, useValue: { jiraBusy: busy } }],
    }).compileComponents();
    fixture = TestBed.createComponent(JiraBusyToast);
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
  });

  it("renders nothing when idle", () => {
    expect(el.querySelector('[role="status"]')).toBeNull();
    expect(el.textContent?.trim()).toBe("");
  });

  it("shows the spinner, count and in-flight key while running", () => {
    patch({
      running: true,
      total: 3,
      done: 1,
      issueKey: "PROJ-2",
      action: "create",
    });
    fixture.detectChanges();
    const toast = el.querySelector('[role="status"]') as HTMLElement;
    expect(toast).toBeTruthy();
    expect(toast.querySelector(".animate-spin")).toBeTruthy();
    expect(toast.textContent).toContain("Jira");
    expect(toast.textContent).toContain("1 of 3");
    expect(toast.textContent).toContain("Adding worklog to PROJ-2…");
    expect((toast.querySelector(".h-full") as HTMLElement).style.width).toBe(
      "33%",
    );
  });

  it("wording follows the action kind (update / delete)", () => {
    patch({ running: true, total: 1, issueKey: "PROJ-1", action: "update" });
    fixture.detectChanges();
    expect(el.textContent).toContain("Updating worklog on PROJ-1…");
    patch({ action: "delete" });
    fixture.detectChanges();
    expect(el.textContent).toContain("Removing worklog from PROJ-1…");
  });

  it("falls back to a generic line between units (no key in flight)", () => {
    patch({ running: true, total: 2, done: 1 });
    fixture.detectChanges();
    expect(el.textContent).toContain("Syncing with Jira…");
  });

  it("returns to empty when the run ends", () => {
    patch({
      running: true,
      total: 1,
      done: 0,
      issueKey: "PROJ-1",
      action: "create",
    });
    fixture.detectChanges();
    expect(el.querySelector('[role="status"]')).toBeTruthy();
    patch({ running: false, done: 0, total: 0, issueKey: null, action: null });
    fixture.detectChanges();
    expect(el.querySelector('[role="status"]')).toBeNull();
  });
});
