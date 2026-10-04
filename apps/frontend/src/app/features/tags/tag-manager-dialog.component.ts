import {
  Component,
  ElementRef,
  inject,
  signal,
  ViewChild,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucidePlus, lucideTrash2 } from "@ng-icons/lucide";
import { HlmBadge } from "@spartan-ng/helm/badge";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogHeader, HlmDialogTitle } from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmItem, HlmItemActions, HlmItemContent } from "@spartan-ng/helm/item";
import { Tag } from "../../../data/domain";
import { TagsService } from "../../../data/tags.service";
import { TimeStore } from "../../../data/time-store";
import { ColorPicker } from "../../shared/color-picker.component";

@Component({
  selector: "app-tag-manager-dialog",
  providers: [provideIcons({ lucidePlus, lucideTrash2 })],
  imports: [
    NgIcon,
    HlmBadge,
    HlmButton,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmItem,
    HlmItemActions,
    HlmItemContent,
    ColorPicker,
  ],
  templateUrl: "./tag-manager-dialog.component.html",
})
export class TagManagerDialog {
  private readonly tagsService = inject(TagsService);
  readonly store = inject(TimeStore);
  readonly newLabel = signal("");
  readonly error = signal("");
  private readonly counts = signal<Record<number, number>>({});
  readonly renamingId = signal<number | null>(null);
  @ViewChild("rename") private renameEl?: ElementRef<HTMLInputElement> | null;
  readonly renameValue = signal("");
  readonly confirmId = signal<number | null>(null);

  constructor() {
    void this.reload();
  }

  usage(id: number): number {
    return this.counts()[id] ?? 0;
  }

  countLabel(id: number): string {
    const n = this.usage(id);
    return `${n} ${n === 1 ? "entry" : "entries"} for this tag`;
  }

  /** Reloads the store (reference data for every view) and this dialog's usage counts. */
  async reload(): Promise<void> {
    const counts = await this.tagsService.usageCounts();
    await this.store.refresh();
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
    setTimeout(() => {
      this.renameEl?.nativeElement.focus({ preventScroll: true });
      this.renameEl?.nativeElement.select();
    });
  }

  cancelRename(): void {
    this.renamingId.set(null);
  }

  async commitRename(id: number): Promise<void> {
    if (this.renamingId() !== id) return;
    const label = this.renameValue().trim();
    const old = this.store.tags().find((t) => t.id === id);
    this.renamingId.set(null);
    if (!old || !label || label === old.label) return;
    try {
      await this.tagsService.rename(id, label);
      this.error.set("");
      // rename changes labels the entry list renders
      await this.reload();
    } catch {
      this.error.set("A tag with that label already exists.");
    }
  }

  askDelete(id: number): void {
    this.confirmId.set(id);
  }

  async setColor(id: number, color: string | null): Promise<void> {
    if (!color) return;
    await this.tagsService.setColor(id, color);
    await this.reload();
  }

  async confirmDelete(id: number): Promise<void> {
    await this.tagsService.remove(id);
    this.confirmId.set(null);
    this.error.set("");
    // deletion untags entries the list renders
    await this.reload();
  }
}
