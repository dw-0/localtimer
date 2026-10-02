import { Component, computed, inject, signal } from "@angular/core";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmComboboxImports } from "@spartan-ng/helm/combobox";
import {
  HlmDatePicker,
  HlmDatePickerInput,
  provideHlmDatePickerConfig,
} from "@spartan-ng/helm/date-picker";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmLabel } from "@spartan-ng/helm/label";
import { Tag, TimeEntry, formatDuration, toLocalIso } from "../data/domain";
import { EntriesService } from "../data/entries.service";
import { EntriesChanged } from "./entries-changed";
import { dayKeyOf, fmtDateTime } from "./time";

/** What the opener (entry list row) passes to the dialog. */
export interface EntryEditContext {
  entry: TimeEntry;
  tags: Tag[];
}

const p2 = (n: number) => String(n).padStart(2, "0");

@Component({
  selector: "app-entry-edit-dialog",
  providers: [
    // date-only editing: the time part lives in the separate time input
    provideHlmDatePickerConfig({
      autoCloseOnSelect: true,
      formatInputDate: (d: Date) => dayKeyOf(d),
      parseDate: (v: string) => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
        return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
      },
    }),
  ],
  imports: [
    HlmButton,
    HlmComboboxImports,
    HlmDatePicker,
    HlmDatePickerInput,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmLabel,
  ],
  template: `
    <div class="flex flex-col gap-4">
      <hlm-dialog-header>
        <div hlmDialogTitle>Edit entry</div>
      </hlm-dialog-header>

      <label class="flex flex-col gap-1.5 text-sm">
        <span hlmLabel>Description</span>
        <input
          hlmInput
          class="h-9"
          placeholder="(no description)"
          [value]="desc()"
          (input)="desc.set($any($event.target).value)" />
      </label>

      <div class="grid grid-cols-2 gap-3">
        <div class="flex flex-col gap-1.5 text-sm">
          <span hlmLabel>Start date</span>
          <hlm-date-picker
            class="w-full"
            [date]="datePart()"
            (dateChange)="onDatePick($event)">
            <hlm-date-picker-input class="w-full" placeholder="YYYY-MM-DD" />
          </hlm-date-picker>
        </div>
        <label class="flex flex-col gap-1.5 text-sm">
          <span hlmLabel>Start time</span>
          <input
            hlmInput
            type="time"
            class="h-9"
            [value]="timeValue()"
            (input)="onTimeChange($any($event.target).value)" />
        </label>
      </div>

      <div class="flex flex-col gap-1.5 text-sm">
        <div class="flex items-baseline justify-between">
          <span hlmLabel>Duration</span>
          <span class="text-muted-foreground tabular-nums">
            ends {{ fmtDateTime(end()) }}
          </span>
        </div>
        <div class="flex items-center gap-1">
          <input
            hlmInput
            type="number"
            min="0"
            max="99"
            class="h-8 w-16 text-right tabular-nums"
            aria-label="hours"
            [value]="durH()"
            (input)="durH.set(num($event))" />
          <span class="text-muted-foreground">h</span>
          <input
            hlmInput
            type="number"
            min="0"
            max="59"
            class="h-8 w-16 text-right tabular-nums"
            aria-label="minutes"
            [value]="durM()"
            (input)="durM.set(min59($event))" />
          <span class="text-muted-foreground">m</span>
          <input
            hlmInput
            type="number"
            min="0"
            max="59"
            class="h-8 w-16 text-right tabular-nums"
            aria-label="seconds"
            [value]="durS()"
            (input)="durS.set(min59($event))" />
          <span class="text-muted-foreground">s</span>
        </div>
      </div>

      <div class="flex flex-col gap-1.5 text-sm">
        <span hlmLabel>Tags</span>
        <hlm-combobox-multiple
          class="w-full"
          [value]="tagIds()"
          (valueChange)="setTagIds($event)">
          <hlm-combobox-chips>
            <ng-template hlmComboboxValues let-values>
              @for (v of values; track v) {
                <hlm-combobox-chip [value]="v">{{
                  tagLabel(v)
                }}</hlm-combobox-chip>
              }
            </ng-template>
            <input hlmComboboxChipInput placeholder="Add tag…" />
          </hlm-combobox-chips>
          <hlm-combobox-content *hlmComboboxPortal>
            <hlm-combobox-empty>No tags yet.</hlm-combobox-empty>
            <div hlmComboboxList>
              @for (t of ctx.tags; track t.id) {
                <hlm-combobox-item [value]="t.id">{{
                  t.label
                }}</hlm-combobox-item>
              }
            </div>
          </hlm-combobox-content>
        </hlm-combobox-multiple>
      </div>

      <hlm-dialog-footer>
        @if (confirming()) {
          <span class="text-sm text-destructive">Delete this entry?</span>
          <div class="flex-1"></div>
          <button
            hlmBtn
            variant="outline"
            size="sm"
            (click)="confirming.set(false)">
            Cancel
          </button>
          <button
            hlmBtn
            variant="destructive"
            size="sm"
            (click)="confirmDelete()">
            Delete
          </button>
        } @else {
          <button
            hlmBtn
            variant="ghost"
            size="sm"
            class="text-destructive"
            (click)="confirming.set(true)">
            Delete
          </button>
          <div class="flex-1"></div>
          <button hlmBtn variant="outline" size="sm" (click)="close()">
            Cancel
          </button>
          <button hlmBtn size="sm" (click)="save()">Save</button>
        }
      </hlm-dialog-footer>
    </div>
  `,
})
export class EntryEditDialog {
  private readonly ref = inject(BrnDialogRef<void>);
  readonly ctx = injectBrnDialogContext<EntryEditContext>();
  private readonly entries = inject(EntriesService);
  private readonly changed = inject(EntriesChanged);

  private readonly initialHm = timeHm(this.ctx.entry.startedAt);
  readonly desc = signal(this.ctx.entry.description);
  /** Local Date; date part via the picker, time part via the time input. */
  readonly start = signal(new Date(this.ctx.entry.startedAt));
  readonly tagIds = signal<number[]>([...this.ctx.entry.tagIds]);
  readonly confirming = signal(false);

  private readonly h0 = Math.floor(this.ctx.entry.duration / 3600);
  private readonly m0 = Math.floor((this.ctx.entry.duration % 3600) / 60);
  private readonly s0 = this.ctx.entry.duration % 60;
  readonly durH = signal(this.h0);
  readonly durM = signal(this.m0);
  readonly durS = signal(this.s0);

  readonly durationSeconds = computed(() => {
    const h = Math.min(99, Math.max(0, this.durH()));
    const m = Math.min(59, Math.max(0, this.durM()));
    const s = Math.min(59, Math.max(0, this.durS()));
    return h * 3600 + m * 60 + s;
  });
  readonly end = computed(
    () => new Date(this.start().getTime() + this.durationSeconds() * 1000),
  );
  readonly datePart = computed(
    () =>
      new Date(
        this.start().getFullYear(),
        this.start().getMonth(),
        this.start().getDate(),
      ),
  );
  readonly timeValue = computed(() => {
    const d = this.start();
    return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  });

  readonly formatDuration = formatDuration;
  readonly fmtDateTime = fmtDateTime;

  onDatePick(d: Date | null): void {
    if (!d) return;
    this.start.update((s) => {
      const n = new Date(s);
      n.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
      return n;
    });
  }

  onTimeChange(v: string): void {
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    if (!m) return;
    // minutes are the edit granularity; keep the stored seconds unless the
    // time actually changes (exact-second data must not be silently lost)
    this.start.update((s) => {
      const n = new Date(s);
      n.setHours(+m[1], +m[2], v === this.initialHm ? s.getSeconds() : 0, 0);
      return n;
    });
  }

  setTagIds(v: unknown): void {
    const ids = (Array.isArray(v) ? v : [])
      .map(Number)
      .filter((n) => Number.isFinite(n));
    this.tagIds.set(ids);
  }

  num(e: Event): number {
    const v = parseInt((e.target as HTMLInputElement).value, 10);
    return Number.isFinite(v) && v >= 0 ? v : 0;
  }

  min59(e: Event): number {
    return Math.min(59, this.num(e));
  }

  tagLabel(id: number): string {
    return this.ctx.tags.find((t) => t.id === id)?.label ?? "";
  }

  close(): void {
    this.ref.close();
  }

  async save(): Promise<void> {
    await this.entries.update(this.ctx.entry.id, {
      description: this.desc(),
      startedAt: toLocalIso(this.start()),
      duration: this.durationSeconds(),
      tagIds: this.tagIds(),
    });
    this.changed.bump();
    this.ref.close();
  }

  async confirmDelete(): Promise<void> {
    await this.entries.remove(this.ctx.entry.id);
    this.changed.bump();
    this.ref.close();
  }
}

function timeHm(iso: string): string {
  const d = new Date(iso);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
