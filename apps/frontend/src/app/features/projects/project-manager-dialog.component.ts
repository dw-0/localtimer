import { Component, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideMoreHorizontal,
  lucidePencil,
  lucidePlus,
  lucideTrash2,
} from "@ng-icons/lucide";
import { HlmBadge } from "@spartan-ng/helm/badge";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogHeader, HlmDialogTitle } from "@spartan-ng/helm/dialog";
import { HlmDropdownMenuImports } from "@spartan-ng/helm/dropdown-menu";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmItem, HlmItemActions, HlmItemContent } from "@spartan-ng/helm/item";
import { Project } from "../../../data/domain";
import { ProjectsService } from "../../../data/projects.service";
import { TimeStore } from "../../../data/time-store";

@Component({
  selector: "app-project-manager-dialog",
  providers: [
    provideIcons({
      lucideMoreHorizontal,
      lucidePencil,
      lucidePlus,
      lucideTrash2,
    }),
  ],
  imports: [
    NgIcon,
    HlmBadge,
    HlmButton,
    HlmDropdownMenuImports,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmItem,
    HlmItemActions,
    HlmItemContent,
  ],
  templateUrl: "./project-manager-dialog.component.html",
})
export class ProjectManagerDialog {
  private readonly projectsService = inject(ProjectsService);
  readonly store = inject(TimeStore);
  readonly newName = signal("");
  readonly error = signal("");
  private readonly counts = signal<Record<number, number>>({});
  readonly renamingId = signal<number | null>(null);
  readonly renameValue = signal("");
  readonly confirmId = signal<number | null>(null);

  constructor() {
    void this.reload();
  }

  usage(id: number): number {
    return this.counts()[id] ?? 0;
  }

  /** Reloads the store (reference data for every view) and this dialog's usage counts. */
  async reload(): Promise<void> {
    const counts = await this.projectsService.usageCounts();
    await this.store.refresh();
    this.counts.set(counts);
  }

  async create(): Promise<void> {
    const name = this.newName().trim();
    if (!name) return;
    try {
      await this.projectsService.create(name);
      this.newName.set("");
      this.error.set("");
      await this.reload();
    } catch {
      this.error.set("A project with that name already exists.");
    }
  }

  startRename(p: Project): void {
    this.renamingId.set(p.id);
    this.renameValue.set(p.name);
  }

  async commitRename(id: number): Promise<void> {
    const name = this.renameValue().trim();
    const old = this.store.projects().find((p) => p.id === id);
    this.renamingId.set(null);
    if (!old || !name || name === old.name) return;
    try {
      await this.projectsService.rename(id, name);
      this.error.set("");
      // rename changes names the entry list renders
      await this.reload();
    } catch {
      this.error.set("A project with that name already exists.");
    }
  }

  askDelete(id: number): void {
    this.confirmId.set(id);
  }

  async confirmDelete(id: number): Promise<void> {
    await this.projectsService.remove(id);
    this.confirmId.set(null);
    this.error.set("");
    // deletion unprojects entries the list renders
    await this.reload();
  }
}
