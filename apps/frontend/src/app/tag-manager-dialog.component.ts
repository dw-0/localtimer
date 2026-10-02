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
import { Tag } from "../data/domain";
import { TagsService } from "../data/tags.service";
import { EntriesChanged } from "./entries-changed";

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
  template: `
    <div class="flex max-h-105 min-h-80 flex-col gap-3">
      <hlm-dialog-header>
        <div hlmDialogTitle>Tags</div>
      </hlm-dialog-header>

      <div class="flex items-center gap-2">
        <input
          hlmInput
          class="h-8 flex-1"
          placeholder="New tag"
          [value]="newLabel()"
          (input)="newLabel.set($any($event.target).value)"
          (keydown.enter)="create()" />
        <button
          hlmBtn
          size="sm"
          [disabled]="!newLabel().trim()"
          (click)="create()">
          <ng-icon name="lucidePlus" />
          Create
        </button>
      </div>
      @if (error(); as err) {
        <p class="text-xs text-destructive">{{ err }}</p>
      }

      <div class="flex-1 overflow-y-auto rounded-lg border">
        @for (t of tags(); track t.id) {
          <div hlmItem class="gap-2 px-2 py-1.5">
            <hlm-item-content class="min-w-0 flex-1">
              @if (renamingId() === t.id) {
                <input
                  hlmInput
                  class="h-7 w-full"
                  [value]="renameValue()"
                  (input)="renameValue.set($any($event.target).value)"
                  (keydown.enter)="commitRename(t.id)"
                  (blur)="commitRename(t.id)" />
              } @else if (confirmId() === t.id) {
                <span class="text-sm text-destructive">
                  Delete "{{ t.label }}"? {{ usage(t.id) }}
                  {{ usage(t.id) === 1 ? "entry" : "entries" }} will lose this
                  tag.
                </span>
              } @else {
                <span class="truncate text-sm">{{ t.label }}</span>
              }
            </hlm-item-content>
            <span
              hlmBadge
              variant="secondary"
              class="shrink-0 text-xs tabular-nums">
              {{ usage(t.id) }} {{ usage(t.id) === 1 ? "entry" : "entries" }}
            </span>
            <hlm-item-actions class="shrink-0">
              @if (confirmId() === t.id) {
                <button
                  hlmBtn
                  variant="outline"
                  size="sm"
                  (click)="confirmId.set(null)">
                  Cancel
                </button>
                <button
                  hlmBtn
                  variant="destructive"
                  size="sm"
                  (click)="confirmDelete(t.id)">
                  <ng-icon name="lucideTrash2" />
                  Delete
                </button>
              } @else {
                <hlm-dropdown-menu>
                  <button
                    hlmBtn
                    variant="ghost"
                    size="icon-sm"
                    hlmDropdownMenuTrigger
                    [hlmDropdownMenuTrigger]="menu"
                    [attr.aria-label]="'Actions for ' + t.label">
                    <ng-icon name="lucideMoreHorizontal" />
                  </button>
                  <ng-template #menu>
                    <div hlmDropdownMenu>
                      <button hlmDropdownMenuItem (click)="startRename(t)">
                        <ng-icon name="lucidePencil" />
                        Rename
                      </button>
                      <button
                        hlmDropdownMenuItem
                        class="text-destructive focus:text-destructive"
                        (click)="askDelete(t.id)">
                        <ng-icon name="lucideTrash2" />
                        Delete
                      </button>
                    </div>
                  </ng-template>
                </hlm-dropdown-menu>
              }
            </hlm-item-actions>
          </div>
        } @empty {
          <div class="p-3 text-sm text-muted-foreground">
            No tags yet — create one above.
          </div>
        }
      </div>
    </div>
  `,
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
