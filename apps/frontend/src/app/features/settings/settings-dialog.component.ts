import {
  Component,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideCalendar,
  lucideCheck,
  lucideDatabase,
  lucideFileDown,
  lucideFileUp,
  lucidePalette,
} from "@ng-icons/lucide";
import { BrnDialogRef } from "@spartan-ng/brain/dialog";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmCheckbox } from "@spartan-ng/helm/checkbox";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogService,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmLabel } from "@spartan-ng/helm/label";
import { HlmSeparator } from "@spartan-ng/helm/separator";
import { firstValueFrom } from "rxjs";
import {
  CsvService,
  ImportIssue,
  ImportResolution,
} from "../../../data/csv.service";
import { TimeStore } from "../../../data/time-store";
import { dayOf, pad2 } from "../../core/time";
import { Timer } from "../timer/timer";
import {
  ACCENT_OPTIONS,
  AppSettings,
  type Accent,
  type Theme,
} from "./app-settings";
import { CsvIssueDialog } from "./csv-issue-dialog.component";

export const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

type PaneKey = "timeline" | "appearance" | "data";

const SECTIONS: { key: PaneKey; label: string; icon: string }[] = [
  { key: "timeline", label: "Timeline", icon: "lucideCalendar" },
  { key: "appearance", label: "Appearance", icon: "lucidePalette" },
  { key: "data", label: "Data", icon: "lucideDatabase" },
];

/** Directory picked in the last save dialog, offered as the next default. */
const LAST_EXPORT_DIR_KEY = "localtimer.lastExportDir";

/** `localtimer-YYYY-MM-DD-HHMMSS.csv`, local time. */
function exportFileName(now = new Date()): string {
  return `localtimer-${dayOf(now)}-${pad2(now.getHours())}${pad2(
    now.getMinutes(),
  )}${pad2(now.getSeconds())}.csv`;
}

@Component({
  selector: "app-settings-dialog",
  providers: [
    provideIcons({
      lucideCalendar,
      lucideCheck,
      lucideDatabase,
      lucideFileDown,
      lucideFileUp,
      lucidePalette,
    }),
  ],
  imports: [
    NgIcon,
    HlmButton,
    HlmCheckbox,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmLabel,
    HlmSeparator,
  ],
  template: `
    <div class="flex flex-col gap-4">
      <hlm-dialog-header>
        <div hlmDialogTitle>Settings</div>
      </hlm-dialog-header>

      <div class="grid grid-cols-[10rem_1px_1fr] gap-x-3">
        <nav class="flex flex-col gap-1" aria-label="Settings sections">
          @for (sec of sections; track sec.key) {
            <button
              hlmBtn
              variant="ghost"
              class="w-full justify-start"
              [class]="
                activePane() === sec.key
                  ? 'bg-muted font-medium text-foreground'
                  : 'text-muted-foreground'
              "
              [attr.aria-current]="activePane() === sec.key ? 'true' : null"
              (click)="setPane(sec.key)">
              <ng-icon [name]="sec.icon" />
              {{ sec.label }}
            </button>
          }
        </nav>
        <hlm-separator orientation="vertical"></hlm-separator>

        <div class="flex min-h-[13rem] flex-col gap-5">
          @switch (activePane()) {
            @case ("timeline") {
              <div class="flex flex-col gap-2">
                <span hlmLabel>Core working time</span>
                <div class="flex items-center gap-2">
                  <input
                    type="time"
                    class="h-8 rounded-md border bg-background px-2 text-sm tabular-nums"
                    [value]="s.coreStart()"
                    [attr.aria-label]="'Core working time start'"
                    (change)="onCoreTime('start', $event)" />
                  <span class="text-muted-foreground">–</span>
                  <input
                    type="time"
                    class="h-8 rounded-md border bg-background px-2 text-sm tabular-nums"
                    [value]="s.coreEnd()"
                    [attr.aria-label]="'Core working time end'"
                    (change)="onCoreTime('end', $event)" />
                </div>
                @if (coreError(); as err) {
                  <p class="text-xs text-destructive">{{ err }}</p>
                }
                <p class="-mt-1 text-xs text-muted-foreground">
                  Highlighted on the day and week time axis; the view starts
                  centered on it.
                </p>
              </div>
              <div class="flex items-center gap-2 text-sm">
                <hlm-checkbox
                  inputId="weekend-visible"
                  aria-label="Show weekends in the week view"
                  [checked]="s.weekendVisible()"
                  (checkedChange)="onWeekend($event)"></hlm-checkbox>
                <label hlmLabel for="weekend-visible">
                  Show weekends in the week view
                </label>
              </div>
              <div class="flex flex-col gap-1">
                <div class="flex items-center gap-2 text-sm">
                  <hlm-checkbox
                    inputId="jira-mode"
                    aria-label="Jira Key"
                    [checked]="s.jiraMode()"
                    [disabled]="jiraLocked()"
                    (checkedChange)="onJiraMode($event)"></hlm-checkbox>
                  <label hlmLabel for="jira-mode">Jira Key</label>
                </div>
                <p class="-mt-1 text-xs text-muted-foreground">
                  Jira-Key neben der Beschreibung erfassen
                </p>
              </div>
            }
            @case ("appearance") {
              <div class="flex flex-col gap-2">
                <span hlmLabel>Theme</span>
                <div
                  class="grid grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5"
                  role="radiogroup"
                  aria-label="Theme">
                  @for (o of themeOptions; track o.value) {
                    <button
                      role="radio"
                      [attr.aria-checked]="s.theme() === o.value"
                      class="rounded-[5px] px-2 py-1.5 text-sm transition-colors"
                      [class]="
                        s.theme() === o.value
                          ? 'bg-background font-medium text-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      "
                      (click)="onTheme(o.value)">
                      {{ o.label }}
                    </button>
                  }
                </div>
              </div>

              <div class="flex flex-col gap-2">
                <span hlmLabel>Accent</span>
                <div class="grid grid-cols-2 gap-1.5">
                  @for (a of accentOptions; track a.value) {
                    <button
                      class="flex items-center gap-2 rounded-md border p-2 text-sm transition-colors"
                      [class]="
                        s.accent() === a.value
                          ? 'border-primary bg-primary/5'
                          : 'hover:bg-muted'
                      "
                      [attr.aria-pressed]="s.accent() === a.value"
                      (click)="onAccent(a.value)">
                      <span
                        class="size-4 shrink-0 rounded-full"
                        [style.background]="a.swatch"></span>
                      <span class="flex-1 text-left">{{ a.label }}</span>
                      @if (s.accent() === a.value) {
                        <ng-icon name="lucideCheck" class="size-3.5" />
                      }
                    </button>
                  }
                </div>
              </div>
            }
            @case ("data") {
              <p class="text-xs text-muted-foreground">
                CSV in and out of your time entries
              </p>
              <div class="flex gap-2">
                <button
                  hlmBtn
                  variant="secondary"
                  size="sm"
                  class="flex-1"
                  [disabled]="!hasEntries()"
                  (click)="exportCsv()">
                  <ng-icon name="lucideFileDown" /> Export
                </button>
                <button
                  hlmBtn
                  variant="secondary"
                  size="sm"
                  class="flex-1"
                  [disabled]="importing()"
                  (click)="openImport()">
                  <ng-icon name="lucideFileUp" /> Import
                </button>
              </div>
            }
          }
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
  private readonly dialog = inject(HlmDialogService);
  private readonly csv = inject(CsvService);
  private readonly store = inject(TimeStore);
  private readonly timer = inject(Timer);
  private readonly importFile =
    viewChild.required<ElementRef<HTMLInputElement>>("importFile");
  readonly sections = SECTIONS;
  readonly activePane = signal<PaneKey>("timeline");
  readonly themeOptions = THEME_OPTIONS;
  readonly accentOptions = ACCENT_OPTIONS;
  /** DB may hold entries outside the loaded window, so this is a dedicated signal. */
  readonly hasEntries = computed(() => this.store.hasEntries());
  /** True while an import is running (issue dialogs may be open). */
  readonly importing = signal(false);
  /** Validation message for the core time inputs; null when consistent. */
  readonly coreError = signal<string | null>(null);
  /**
   * The Jira toggle is locked while a session runs: the key of the running
   * entry stays editable in the timer until it is stopped, and switching
   * the mode mid-run would hide the field out from under it.
   */
  readonly jiraLocked = computed(() => this.timer.running() !== null);

  setPane(key: PaneKey): void {
    this.activePane.set(key);
  }

  onTheme(v: Theme): void {
    this.s.setTheme(v);
  }

  onAccent(a: Accent): void {
    this.s.setAccent(a);
  }

  onCoreTime(which: "start" | "end", e: Event): void {
    const value = (e.target as HTMLInputElement).value;
    const ok = this.s.setCoreTimes(
      which === "start" ? value : this.s.coreStart(),
      which === "end" ? value : this.s.coreEnd(),
    );
    this.coreError.set(ok ? null : "Start must be before end");
  }

  onWeekend(checked: boolean): void {
    this.s.setWeekendVisible(checked);
  }

  onJiraMode(enabled: boolean): void {
    if (this.jiraLocked()) return; // the checkbox is disabled anyway; the guard is the snap-back
    this.s.setJiraMode(enabled);
  }

  exportCsv(): void {
    void this.csv
      .exportText()
      .then((text) =>
        "__TAURI_INTERNALS__" in window
          ? this.nativeExport(text)
          : this.browserExport(text),
      )
      .catch((err) => {
        console.error(err);
        toast.error("Export failed");
      });
  }

  private async nativeExport(text: string): Promise<void> {
    const name = exportFileName();
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { writeTextFile } = await import("@tauri-apps/plugin-fs");
    const lastDir = localStorage.getItem(LAST_EXPORT_DIR_KEY);
    const path = await save({
      defaultPath: lastDir ? `${lastDir}/${name}` : name,
    });
    if (!path) {
      toast.info("Export cancelled");
      return;
    }
    await writeTextFile(path, text);
    // Forward slashes: rfd accepts them on Windows too.
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    if (cut > 0) {
      localStorage.setItem(LAST_EXPORT_DIR_KEY, path.slice(0, cut));
    }
    toast.success(`Exported ${path}`);
  }

  private browserExport(text: string): void {
    const name = exportFileName();
    const url = URL.createObjectURL(
      new Blob([text], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${name}`);
  }

  openImport(): void {
    this.importFile().nativeElement.click();
  }

  async onImportFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    this.importing.set(true);
    try {
      const res = await this.csv.importText(
        await file.text(),
        (issue) => this.openIssueDialog(issue),
        file.name,
      );
      await this.store.refresh();
      if (res.cancelled) {
        toast.warning(
          `Import stopped — ${res.imported} entries imported so far`,
        );
      } else if (res.skipped > 0 || res.fixed > 0) {
        const bits = [
          res.fixed > 0 ? `fixed ${res.fixed}` : null,
          res.skipped > 0 ? `skipped ${res.skipped}` : null,
        ]
          .filter((b) => b !== null)
          .join(", ");
        toast.success(`Imported ${res.imported} entries (${bits})`);
      } else {
        toast.success(`Imported ${res.imported} entries`);
      }
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Import failed");
    } finally {
      this.importing.set(false);
    }
  }

  /**
   * Open the row-issue dialog and wait for its resolution. Dismissing it
   * (Esc / backdrop) resolves as a cancel of the whole import.
   */
  private openIssueDialog(issue: ImportIssue): Promise<ImportResolution> {
    const ref = this.dialog.open<ImportResolution | undefined>(CsvIssueDialog, {
      context: { issue },
    });
    return firstValueFrom(ref.closed$).then((r) => r ?? { kind: "cancel" });
  }

  close(): void {
    this.ref.close();
  }
}
