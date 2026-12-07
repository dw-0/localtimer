import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Tag } from "../../../data/domain";
import { TagChip } from "./tag-chip.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

@Component({
  imports: [TagChip],
  template: `<app-tag-chip
    [tag]="tag"
    [removable]="removable"
    (remove)="removed = true" />`,
})
class Host {
  tag: Tag = { id: 1, label: "Work", color: "#3b82f6" };
  removable = false;
  removed = false;
}

function render(tag: Tag, removable = false): Host {
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.tag = tag;
  fixture.componentInstance.removable = removable;
  fixture.detectChanges();
  return fixture.componentInstance;
}

function pill(): HTMLElement {
  return document.querySelector('[data-slot="tag-pill"]') as HTMLElement;
}

describe("TagChip", () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Host],
    }).compileComponents();
  });

  it("renders the label and no provenance marker for a manual tag", () => {
    render({ id: 1, label: "Work", color: "#3b82f6" });
    expect(pill().textContent).toContain("Work");
    expect(pill().querySelector("[title]")).toBeNull();
  });

  it("marks a rule-created tag with a tooltip naming the creating field", () => {
    render({
      id: 2,
      label: "Backend",
      color: "#8b5cf6",
      sourceField: "customfield_xxxxx",
    });
    const icon = pill().querySelector("[title]");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("title")).toBe(
      "Created by Jira rule (customfield_xxxxx)",
    );
  });

  it("emits remove and keeps the marker when removable", async () => {
    const host = render(
      { id: 3, label: "Ops", color: null, sourceField: "customfield_yyyyy" },
      true,
    );
    const btn = pill().querySelector("button") as HTMLButtonElement;
    btn.click();
    await flush();
    expect(host.removed).toBe(true);
    expect(pill().querySelector("[title]")).not.toBeNull();
  });
});
