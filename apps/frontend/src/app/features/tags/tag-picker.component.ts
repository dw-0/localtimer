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
import { lucideCheck, lucidePlus, lucideTag, lucideX } from "@ng-icons/lucide";
import { BrnPopover } from "@spartan-ng/brain/popover";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmPopoverImports } from "@spartan-ng/helm/popover";
import { Tag } from "../../../data/domain";
import { TagsService } from "../../../data/tags.service";

/**
 * Tag picker: selected tags as colored pills (× removes), plus a + button
 * that opens a popover with a search field, the tag list (click to add),
 * and a "Create" row for new names. Used by the running entry row and the
 * entry edit dialog, so tag colors stay consistent everywhere.
 */
@Component({
  selector: "app-tag-picker",
  providers: [provideIcons({ lucideCheck, lucidePlus, lucideTag, lucideX })],
  imports: [NgIcon, HlmButton, HlmInput, HlmPopoverImports],
  template: `
    <div class="flex min-w-0 flex-wrap items-center gap-1.5">
      @for (id of tagIds(); track id) {
        @let t = tagById(id);
        @if (t) {
          <span
            data-slot="tag-pill"
            class="inline-flex h-7 items-center gap-1 rounded-md border pr-1 pl-2 text-[0.8rem] motion-safe:animate-tag-pill-in"
            [style.background]="t.color ? t.color + '26' : null"
            [style.color]="t.color"
            [style.borderColor]="t.color ? t.color + '40' : null">
            {{ t.label }}
            <button
              class="-mr-0.5 inline-flex size-4 items-center justify-center rounded-full transition-colors hover:bg-foreground/10"
              [attr.aria-label]="'Remove tag ' + t.label"
              (click)="remove(id)">
              <ng-icon name="lucideX" class="size-3" />
            </button>
          </span>
        }
      }
      <hlm-popover>
        <button
          hlmPopoverTrigger
          hlmBtn
          variant="outline"
          size="icon-sm"
          [attr.aria-label]="'Add tag'">
          <ng-icon name="lucideTag" />
        </button>
        <hlm-popover-content
          *hlmPopoverPortal
          sideOffset="4"
          class="w-60 gap-0 p-0">
          <div class="border-b p-2">
            <input
              hlmInput
              class="h-8"
              placeholder="Search or create…"
              [value]="query()"
              (input)="query.set($any($event.target).value)" />
          </div>
          <div class="max-h-60 overflow-y-auto p-1">
            @if (showCreate()) {
              <button
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted"
                [attr.aria-label]="'Create tag'"
                (click)="createAndPick()">
                <ng-icon
                  name="lucidePlus"
                  class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="truncate">Create "{{ query().trim() }}"</span>
              </button>
            }
            @for (t of filtered(); track t.id) {
              <button
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted"
                (click)="pick(t.id)">
                <span
                  class="size-2 shrink-0 rounded-full"
                  [style.background]="t.color"
                  [class.bg-muted-foreground/30]="!t.color"></span>
                <span class="truncate">{{ t.label }}</span>
                @if (tagIds().includes(t.id)) {
                  <ng-icon
                    name="lucideCheck"
                    class="ml-auto size-3.5 shrink-0 text-muted-foreground" />
                }
              </button>
            }
            @if (filtered().length === 0 && !showCreate()) {
              <div class="px-2 py-1.5 text-xs text-muted-foreground">
                @if (all().length === 0) {
                  No tags yet — type a name to create one.
                } @else {
                  No matching tags.
                }
              </div>
            }
          </div>
        </hlm-popover-content>
      </hlm-popover>
    </div>
  `,
})
export class TagPicker {
  readonly tagIds = input.required<number[]>();
  readonly tagIdsChange = output<number[]>();

  private readonly tagsService = inject(TagsService);
  readonly all = signal<Tag[]>([]);
  readonly query = signal("");
  /** Class-token query: a string query does not match BrnPopover, which the hlm wrapper applies as a host directive. */
  @ViewChild(BrnPopover, { static: false })
  readonly brnPopover: BrnPopover | undefined;

  readonly filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    const ts = this.all();
    return q === "" ? ts : ts.filter((t) => t.label.toLowerCase().includes(q));
  });

  readonly showCreate = computed(() => {
    const q = this.query().trim().toLowerCase();
    return q !== "" && !this.all().some((t) => t.label.toLowerCase() === q);
  });

  constructor() {
    void this.tagsService.list().then((tags) => this.all.set(tags));
  }

  tagById(id: number): Tag | undefined {
    return this.all().find((t) => t.id === id);
  }

  private emit(next: number[]): void {
    this.tagIdsChange.emit(next);
  }

  remove(id: number): void {
    this.emit(this.tagIds().filter((x) => x !== id));
  }

  /** Toggles the tag; stays open so several can be toggled in a row. */
  pick(id: number): void {
    const ids = this.tagIds();
    const wasApplied = ids.includes(id);
    this.emit(wasApplied ? ids.filter((x) => x !== id) : [...ids, id]);
    // keep the query on deselect, so several matches can be removed in a row
    if (!wasApplied) this.query.set("");
  }

  async createAndPick(): Promise<void> {
    const name = this.query().trim();
    if (!name) return;
    // attach a same-spelling tag instead of hitting the UNIQUE label constraint
    let tag = this.all().find(
      (t) => t.label.toLowerCase() === name.toLowerCase(),
    );
    if (!tag) {
      tag = await this.tagsService.create(name);
      this.all.update((ts) => [...ts, tag!]);
    }
    if (!this.tagIds().includes(tag.id)) {
      this.emit([...this.tagIds(), tag.id]);
    }
    this.query.set("");
    this.brnPopover?.close();
  }
}
