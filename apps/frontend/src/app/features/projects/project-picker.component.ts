import {
  Component,
  ViewChild,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideFolder, lucidePlus } from "@ng-icons/lucide";
import { BrnPopover } from "@spartan-ng/brain/popover";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmPopoverImports } from "@spartan-ng/helm/popover";
import { ProjectsService } from "../../../data/projects.service";
import { TimeStore } from "../../../data/time-store";
import { reportFailure } from "../../shared/errors";
import { ProjectBadge } from "./project-badge.component";

/**
 * Project picker: the one optional project per entry. With none selected,
 * an icon button opens a toggl-style popover — search field, a "No project"
 * row, the project list with radio selection, and a "Create" row for new
 * names; picking replaces the selection and closes the popover. With a
 * project selected, the button shows its name and re-opens the same list.
 */
@Component({
  selector: "app-project-picker",
  providers: [provideIcons({ lucideFolder, lucidePlus })],
  imports: [NgIcon, HlmButton, HlmInput, HlmPopoverImports, ProjectBadge],
  template: `
    <div class="flex min-w-0 items-center gap-1.5">
      <hlm-popover>
        @if (project(); as p) {
          <button
            hlmPopoverTrigger
            class="inline-flex rounded-md focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            [attr.aria-label]="'Change project'">
            <app-project-badge [project]="p" />
          </button>
        } @else {
          <button
            hlmPopoverTrigger
            hlmBtn
            variant="outline"
            size="icon-sm"
            [attr.aria-label]="'Add project'">
            <ng-icon name="lucideFolder" class="shrink-0" />
          </button>
        }
        <hlm-popover-content
          *hlmPopoverPortal
          sideOffset="4"
          class="w-60 gap-0 p-0">
          <div class="border-b p-2">
            <input
              hlmInput
              autocomplete="off"
              autocorrect="off"
              class="h-8"
              placeholder="Search or create…"
              [value]="query()"
              (input)="query.set($any($event.target).value)" />
          </div>
          <div class="max-h-60 overflow-y-auto p-1">
            @if (showCreate()) {
              <button
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted"
                [attr.aria-label]="'Create project'"
                (click)="createAndPick()">
                <ng-icon
                  name="lucidePlus"
                  class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="truncate">Create "{{ query().trim() }}"</span>
              </button>
            }
            <button
              class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted"
              [attr.aria-label]="'No project'"
              (click)="pick(null)">
              <span
                class="flex size-3.5 shrink-0 items-center justify-center rounded-full border"
                [class.border-muted-foreground/30]="projectId() !== null"
                [class.border-primary]="projectId() === null">
                @if (projectId() === null) {
                  <span class="size-1.5 rounded-full bg-primary"></span>
                }
              </span>
              <span class="text-muted-foreground">No project</span>
            </button>
            @for (p of filtered(); track p.id) {
              <button
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted"
                [attr.aria-label]="'Project ' + p.name"
                (click)="pick(p.id)">
                <span
                  class="flex size-3.5 shrink-0 items-center justify-center rounded-full border"
                  [class.border-muted-foreground/30]="projectId() !== p.id"
                  [class.border-primary]="projectId() === p.id">
                  @if (projectId() === p.id) {
                    <span class="size-1.5 rounded-full bg-primary"></span>
                  }
                </span>
                <span
                  class="size-2 shrink-0 rounded-full"
                  [style.background]="p.color"
                  [class.bg-muted-foreground/30]="!p.color"></span>
                <span class="truncate">{{ p.name }}</span>
              </button>
            }
            @if (filtered().length === 0 && !showCreate()) {
              <div class="px-2 py-1.5 text-xs text-muted-foreground">
                @if (store.projects().length === 0) {
                  No projects yet — type a name to create one.
                } @else {
                  No matching projects.
                }
              </div>
            }
          </div>
        </hlm-popover-content>
      </hlm-popover>
    </div>
  `,
})
export class ProjectPicker {
  readonly projectId = input<number | null>(null);
  readonly projectIdChange = output<number | null>();

  readonly store = inject(TimeStore);
  private readonly projectsService = inject(ProjectsService);
  readonly query = signal("");
  /** Class-token query: a string query does not match BrnPopover, which the hlm wrapper applies as a host directive. */
  @ViewChild(BrnPopover, { static: false })
  readonly brnPopover: BrnPopover | undefined;

  readonly project = computed(() => {
    const id = this.projectId();
    if (id === null || id === undefined) return undefined;
    return this.store.projects().find((p) => p.id === id);
  });

  readonly filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    const ps = this.store.projects();
    return q === "" ? ps : ps.filter((p) => p.name.toLowerCase().includes(q));
  });

  readonly showCreate = computed(() => {
    const q = this.query().trim().toLowerCase();
    return (
      q !== "" && !this.store.projects().some((p) => p.name.toLowerCase() === q)
    );
  });

  private emit(next: number | null): void {
    this.projectIdChange.emit(next);
  }

  /** Single pick (toggl-style): replace the selection and close the popover. */
  pick(id: number | null): void {
    this.emit(id);
    this.query.set("");
    this.brnPopover?.close();
  }

  async createAndPick(): Promise<void> {
    const name = this.query().trim();
    if (!name) return;
    // attach a same-spelling project instead of hitting the UNIQUE name constraint
    let project = this.store
      .projects()
      .find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (!project) {
      try {
        project = await this.projectsService.create(name);
        await this.store.refresh();
      } catch (err) {
        reportFailure("Failed to create project", err);
        return;
      }
    }
    this.emit(project.id);
    this.query.set("");
    this.brnPopover?.close();
  }
}
