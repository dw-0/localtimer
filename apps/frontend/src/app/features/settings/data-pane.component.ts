import {
  Component,
  ElementRef,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideFileDown, lucideFileUp } from "@ng-icons/lucide";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { firstValueFrom } from "rxjs";
import { MAX_IMPORT_FILE_BYTES } from "../../../data/csv";
import {
  CsvService,
  ImportIssue,
  ImportResolution,
} from "../../../data/csv.service";
import { TimeStore } from "../../../data/time-store";
import { dayOf, pad2 } from "../../core/time";
import { CsvIssueDialog } from "./csv-issue-dialog.component";

/** Directory picked in the last save dialog, offered as the next default. */
const LAST_EXPORT_DIR_KEY = "localtimer.lastExportDir";

/** `localtimer-YYYY-MM-DD-HHMMSS.csv`, local time. */
function exportFileName(now = new Date()): string {
  return `localtimer-${dayOf(now)}-${pad2(now.getHours())}${pad2(
    now.getMinutes(),
  )}${pad2(now.getSeconds())}.csv`;
}

/** The settings dialog's Data pane: CSV export and import, including the
 *  per-row resolution dialog the import stops on. */
@Component({
  selector: "app-data-pane",
  host: { class: "flex min-w-0 flex-col gap-4" },
  imports: [NgIcon, HlmButton],
  providers: [provideIcons({ lucideFileDown, lucideFileUp })],
  templateUrl: "./data-pane.component.html",
})
export class DataPane {
  private readonly csv = inject(CsvService);
  private readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);
  private readonly importFile =
    viewChild.required<ElementRef<HTMLInputElement>>("importFile");

  /** DB may hold entries outside the loaded window, so this is a dedicated signal. */
  readonly hasEntries = this.store.hasEntries;
  /** True while an import is running (issue dialogs may be open). */
  readonly importing = signal(false);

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
    const lastDir = localStorage.getItem(LAST_EXPORT_DIR_KEY);
    const path = await this.csv.nativeSave(
      text,
      lastDir ? `${lastDir}/${name}` : name,
    );
    if (!path) {
      toast.info("Export cancelled");
      return;
    }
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
    // Guarded before the read: an over-cap file would bloat the render
    // process long before any validation runs.
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      toast.error(
        `Import aborted — file is over the ${
          MAX_IMPORT_FILE_BYTES / (1024 * 1024)
        } MiB cap`,
      );
      return;
    }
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
}
