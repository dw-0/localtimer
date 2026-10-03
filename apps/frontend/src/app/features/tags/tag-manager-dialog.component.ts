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
import { Tag } from "../../../data/domain";
import { TagsService } from "../../../data/tags.service";
import { EntriesChanged } from "../../core/entries-changed";

@Component({
  selector: "app-tag-manager-dialog",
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
  templateUrl: "./tag-manager-dialog.component.html",
})
export class TagManagerDialog {
  private readonly tagsService = inject(TagsService);
  private readonly changed = inject(EntriesChanged);

  readonly tags = signal<Tag[]>([]);
  private readonly counts = signal<Record<number, number>>({});
  readonly newLabel = signal("");
  readonly error = signal("");
  readonly renamingId = signal<number | null>(null);
  readonly renameValue = signal("");
  readonly confirmId = signal<number | null>(null);

  constructor() {
    void this.reload();
  }

  usage(id: number): number {
    return this.counts()[id] ?? 0;
  }

  async reload(): Promise<void> {
    const [tags, counts] = await Promise.all([
      this.tagsService.list(),
      this.tagsService.usageCounts(),
    ]);
    this.tags.set(tags);
    this.counts.set(counts);
  }

  async create(): Promise<void> {
    const label = this.newLabel().trim();
    if (!label) return;
    try {
      await this.tagsService.create(label);
      this.newLabel.set("");
      this.error.set("");
      await this.reload();
    } catch {
      this.error.set("A tag with that label already exists.");
    }
  }

  startRename(t: Tag): void {
    this.renamingId.set(t.id);
    this.renameValue.set(t.label);
  }

  async commitRename(id: number): Promise<void> {
    const label = this.renameValue().trim();
    const old = this.tags().find((t) => t.id === id);
    this.renamingId.set(null);
    if (!old || !label || label === old.label) return;
    try {
      await this.tagsService.rename(id, label);
      this.error.set("");
      // rename changes labels the entry list renders
      this.changed.bump();
      await this.reload();
    } catch {
      this.error.set("A tag with that label already exists.");
    }
  }

  askDelete(id: number): void {
    this.confirmId.set(id);
  }

  async confirmDelete(id: number): Promise<void> {
    await this.tagsService.remove(id);
    this.confirmId.set(null);
    this.error.set("");
    // deletion untags entries the list renders
    this.changed.bump();
    await this.reload();
  }
}
