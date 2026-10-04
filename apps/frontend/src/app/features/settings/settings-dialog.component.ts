import { Component, ElementRef, inject, viewChild } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideFileDown, lucideFileUp } from "@ng-icons/lucide";
import { toast } from "@spartan-ng/brain/sonner";
import { CsvService } from "../../../data/csv.service";
import { dayKeyOf } from "../../core/time";
import { EntriesChanged } from "../../core/entries-changed";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmLabel } from "@spartan-ng/helm/label";
import { HlmSelectImports } from "@spartan-ng/helm/select";
import {
  ACCENT_OPTIONS,
  AppSettings,
  type Accent,
  type Theme,
} from "./app-settings";

export const ROUNDING_OPTIONS = [
  { value: 0, label: "Off" },
  { value: 900, label: "15 min" },
  { value: 3600, label: "1 h" },
] as const;

export const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

@Component({
  selector: "app-settings-dialog",
  providers: [provideIcons({ lucideFileDown, lucideFileUp })],
  imports: [
    NgIcon,
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmLabel,
    HlmSelectImports,
  ],
  template: `
    <div class="flex w-72 flex-col gap-4">
      <hlm-dialog-header>
        <div hlmDialogTitle>Settings</div>
      </hlm-dialog-header>

      <div class="flex flex-col gap-1.5 text-sm">
        <span hlmLabel>Display rounding</span>
        <div
          hlmSelect
          [value]="s.rounding()"
          [itemToString]="roundingLabel"
          (valueChange)="onRounding($event)">
          <hlm-select-trigger class="w-full">
            <hlm-select-value />
          </hlm-select-trigger>
          <hlm-select-content *hlmSelectPortal>
            @for (o of ROUNDING_OPTIONS; track o.value) {
              <hlm-select-item [value]="o.value">{{ o.label }}</hlm-select-item>
            }
          </hlm-select-content>
        </div>
      </div>

      <div class="flex flex-col gap-1.5 text-sm">
        <span hlmLabel>Theme</span>
        <div
          hlmSelect
          [value]="s.theme()"
          [itemToString]="themeLabel"
          (valueChange)="onTheme($event)">
          <hlm-select-trigger class="w-full">
            <hlm-select-value />
          </hlm-select-trigger>
          <hlm-select-content *hlmSelectPortal>
            @for (o of THEME_OPTIONS; track o.value) {
              <hlm-select-item [value]="o.value">{{ o.label }}</hlm-select-item>
            }
          </hlm-select-content>
        </div>
      </div>

      <div class="flex flex-col gap-1.5 text-sm">
        <span hlmLabel>Accent</span>
        <div class="flex items-center gap-2">
          @for (a of ACCENT_OPTIONS; track a.value) {
            <button
              class="size-8 rounded-full transition-transform hover:scale-110"
              [style.background]="a.swatch"
              [class]="
                s.accent() === a.value
                  ? 'ring-2 ring-foreground ring-offset-2 ring-offset-popover'
                  : ''
              "
              [title]="a.label"
              [attr.aria-label]="'Accent: ' + a.label"
              (click)="onAccent(a.value)"></button>
          }
        </div>
      </div>

      <hr class="my-1 border-border" />

      <div class="flex flex-col gap-1.5 text-sm">
        <span hlmLabel>Import / Export</span>
        <p class="text-muted-foreground">
          Import and export time entries as CSV
        </p>
        <div class="flex items-center gap-2 pt-1">
          <button
            hlmBtn
            variant="secondary"
            size="sm"
            class="flex-1"
            (click)="exportCsv()">
            <ng-icon name="lucideFileDown" />
            Export
          </button>
          <button
            hlmBtn
            variant="secondary"
            size="sm"
            class="flex-1"
            (click)="openImport()">
            <ng-icon name="lucideFileUp" />
            Import
          </button>
        </div>
      </div>

      <hlm-dialog-footer>
        <div class="flex-1"></div>
        <button hlmBtn size="sm" (click)="close()">Done</button>
      </hlm-dialog-footer>

      <input
        #importFile
        type="file"
        accept=".csv,text/csv"
        class="hidden"
        (change)="onImportFile($event)" />
    </div>
  `,
})
export class SettingsDialog {
  readonly s = inject(AppSettings);
  private readonly ref = inject(BrnDialogRef<void>);
  private readonly csv = inject(CsvService);
  private readonly changed = inject(EntriesChanged);
  private readonly importFile =
    viewChild.required<ElementRef<HTMLInputElement>>("importFile");
  readonly ROUNDING_OPTIONS = ROUNDING_OPTIONS;
  readonly THEME_OPTIONS = THEME_OPTIONS;
  readonly ACCENT_OPTIONS = ACCENT_OPTIONS;

  readonly roundingLabel = (v: unknown): string =>
    ROUNDING_OPTIONS.find((o) => o.value === Number(v))?.label ?? String(v);

  readonly themeLabel = (v: unknown): string =>
    THEME_OPTIONS.find((o) => o.value === v)?.label ?? String(v);

  onRounding(v: number | null | undefined): void {
    if (typeof v === "number") this.s.setRounding(v);
  }

  onTheme(v: Theme | null | undefined): void {
    if (v === "system" || v === "light" || v === "dark") this.s.setTheme(v);
  }

  onAccent(a: Accent): void {
    this.s.setAccent(a);
  }

  exportCsv(): void {
    void this.csv
      .exportText()
      .then((text) => {
        const name = `localtime-${dayKeyOf(new Date())}.csv`;
        const url = URL.createObjectURL(
          new Blob([text], { type: "text/csv;charset=utf-8" }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        URL.revokeObjectURL(url);
        toast.success(`Exported ${name}`);
      })
      .catch((err) => {
        console.error(err);
        toast.error("Export failed");
      });
  }

  openImport(): void {
    this.importFile().nativeElement.click();
  }

  async onImportFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      const res = await this.csv.importText(await file.text());
      this.changed.bump();
      toast.success(
        res.skipped > 0
          ? `Imported ${res.imported} entries, skipped ${res.skipped}`
          : `Imported ${res.imported} entries`,
      );
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Import failed");
    }
  }

  close(): void {
    this.ref.close();
  }
}
