import { Component, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../../data/executor";
import { ProjectPicker } from "./project-picker.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

@Component({
  imports: [ProjectPicker],
  template: `<app-project-picker
    [projectId]="id()"
    (projectIdChange)="id.set($event)" />`,
})
class TestHost {
  readonly id = signal<number | null>(null);
}

let exec: NodeSqliteExecutor;

function createHost(initial: number | null = null) {
  const fixture = TestBed.createComponent(TestHost);
  fixture.componentInstance.id.set(initial);
  fixture.detectChanges();
  return fixture;
}

function rowButtons(): HTMLElement[] {
  return [
    ...document.querySelectorAll(
      '[data-slot="popover-content"] button[aria-label^="Project"], [data-slot="popover-content"] button[aria-label="No project"]',
    ),
  ] as HTMLElement[];
}

describe("ProjectPicker", () => {
  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      imports: [TestHost],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
  });

  async function seedProject(name: string): Promise<number> {
    const rows = await exec.select<{ id: number }>(
      "INSERT INTO projects (name) VALUES (?) RETURNING id",
      [name],
    );
    return rows[0].id;
  }

  it("shows an icon button with no project, and a named pill with one", async () => {
    const acme = await seedProject("ACME");

    const noP = createHost(null);
    expect(
      noP.nativeElement.querySelector('button[aria-label="Add project"]'),
    ).toBeTruthy();

    const withP = createHost(acme);
    await flush();
    withP.detectChanges();
    const btn = withP.nativeElement.querySelector(
      'button[aria-label="Change project"]',
    ) as HTMLElement;
    expect(btn).toBeTruthy();
    expect(btn.textContent).toContain("ACME");
  });

  it("opens the list with a 'No project' row and project rows; picking one updates the binding and closes the popover", async () => {
    await seedProject("ACME");
    const beta = await seedProject("Beta");
    const fixture = createHost(null);
    await flush();
    fixture.detectChanges();

    fixture.nativeElement
      .querySelector('button[aria-label="Add project"]')
      .click();
    await flush();
    fixture.detectChanges();

    const rows = rowButtons();
    expect(rows.map((r) => r.textContent?.trim())).toEqual([
      "No project",
      "ACME",
      "Beta",
    ]);

    rows[2].click(); // Beta
    await flush();
    fixture.detectChanges();

    expect(fixture.componentInstance.id()).toBe(beta);
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull(); // single pick closes
  });

  it("'No project' clears the selection and closes", async () => {
    const acme = await seedProject("ACME");
    const fixture = createHost(acme);
    await flush();
    fixture.detectChanges();

    fixture.nativeElement
      .querySelector('button[aria-label="Change project"]')
      .click();
    await flush();
    fixture.detectChanges();

    rowButtons()[0].click(); // No project
    await flush();
    fixture.detectChanges();

    expect(fixture.componentInstance.id()).toBeNull();
    expect(
      fixture.nativeElement.querySelector('button[aria-label="Add project"]'),
    ).toBeTruthy(); // back to icon button
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
  });

  it("shows the current selection's radio as filled", async () => {
    await seedProject("ACME");
    const beta = await seedProject("Beta");
    const fixture = createHost(beta);
    await flush();
    fixture.detectChanges();

    fixture.nativeElement
      .querySelector('button[aria-label="Change project"]')
      .click();
    await flush();
    fixture.detectChanges();

    const rows = rowButtons();
    const radio = (r: HTMLElement) =>
      r.querySelector("span")?.querySelector(".bg-primary") !== null;
    expect(radio(rows[0])).toBe(false); // No project
    expect(radio(rows[1])).toBe(false); // ACME
    expect(radio(rows[2])).toBe(true); // Beta
  });

  it("search filters the list and offers a create row that creates and picks", async () => {
    await seedProject("ACME");
    const fixture = createHost(null);
    await flush();
    fixture.detectChanges();

    fixture.nativeElement
      .querySelector('button[aria-label="Add project"]')
      .click();
    await flush();
    fixture.detectChanges();

    const search = document.querySelector(
      'input[placeholder="Search or create…"]',
    ) as HTMLInputElement;
    search.value = "inv";
    search.dispatchEvent(new Event("input"));
    await flush();
    fixture.detectChanges();

    const createBtn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes('Create "inv"'),
    ) as HTMLElement;
    expect(createBtn).toBeTruthy();
    createBtn.click();
    await flush();
    fixture.detectChanges();

    expect(fixture.componentInstance.id()).not.toBe(null);
    const names = await exec.select("SELECT name FROM projects");
    expect(names.map((r: { name: string }) => r.name)).toEqual(["ACME", "inv"]);
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
  });
});
