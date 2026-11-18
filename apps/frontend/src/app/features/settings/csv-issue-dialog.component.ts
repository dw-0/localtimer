import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideSparkles, lucideX } from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmLabel } from "@spartan-ng/helm/label";
import { ImportIssue, ImportResolution } from "../../../data/csv.service";

export interface CsvIssueContext {
  issue: ImportIssue;
}

/**
 * One unparseable import row, live-editable. Every column of the row is an
 * input; a column that fails validation shows its error underneath and the
 * suggested fix stays one click away (Auto-Fix). Continue re-validates
 * before the row is accepted; Skip discards it; Esc cancels the import.
 */
@Component({
  selector: "app-csv-issue-dialog",
  host: { class: "min-w-0" },
  providers: [provideIcons({ lucideSparkles, lucideX })],
  imports: [
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmLabel,
    NgIcon,
  ],
  templateUrl: "./csv-issue-dialog.component.html",
})
export class CsvIssueDialog {
  private readonly ref = inject(BrnDialogRef<ImportResolution | undefined>);
  readonly issue = injectBrnDialogContext<CsvIssueContext>().issue;

  readonly values = signal<string[]>(this.issue.columns.map((c) => c.value));
  readonly errors = computed(() =>
    this.values().map((v, i) => this.issue.columns[i].check(v)),
  );
  readonly allValid = computed(() => this.errors().every((e) => e === null));
  readonly anyFixable = this.issue.columns.some(
    (c) => c.error !== null && c.fix !== null,
  );

  onColumnInput(index: number, value: string): void {
    this.values.update((vs) => vs.map((v, j) => (j === index ? value : v)));
  }

  autoFix(): void {
    this.values.set(this.issue.columns.map((c) => c.fix ?? c.value));
  }

  continueImport(): void {
    if (!this.allValid()) return;
    this.ref.close({ kind: "values", values: this.values() });
  }

  skip(): void {
    this.ref.close({ kind: "skip" });
  }

  /** Esc / backdrop — the caller maps this to cancelling the import. */
  close(): void {
    this.ref.close();
  }
}
