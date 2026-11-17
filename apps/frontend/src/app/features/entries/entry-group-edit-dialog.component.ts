import { Component, inject, signal } from "@angular/core";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmLabel } from "@spartan-ng/helm/label";
import { EntryGroup } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { TimeStore } from "../../../data/time-store";
import { reportFailure } from "../../shared/errors";
import { JiraSyncService } from "./jira-sync.service";
import { ProjectPicker } from "../projects/project-picker.component";
import { TagPicker } from "../tags/tag-picker.component";

/** What the opener (group row in the entry list) passes to the dialog. */
export interface EntryGroupEditContext {
  group: EntryGroup;
}

/**
 * Edit the shared description + tags of a multi-entry group: the change is
 * applied to every entry in the group. Deleting removes the whole group.
 * Deliberately separate from EntryEditDialog — that one edits a single
 * entry's full shape (date, time, duration), which a group cannot have.
 */
@Component({
  selector: "app-entry-group-edit-dialog",
  imports: [
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmLabel,
    TagPicker,
    ProjectPicker,
  ],
  templateUrl: "./entry-group-edit-dialog.component.html",
})
export class EntryGroupEditDialog {
  private readonly ref = inject(BrnDialogRef<void>);
  readonly ctx = injectBrnDialogContext<EntryGroupEditContext>();
  private readonly entries = inject(EntriesService);
  private readonly store = inject(TimeStore);
  private readonly jiraSync = inject(JiraSyncService);

  readonly desc = signal(this.ctx.group.description);
  readonly tagIds = signal<number[]>([...this.ctx.group.tagIds]);
  readonly projectId = signal<number | null>(this.ctx.group.projectId);
  readonly entryCount = this.ctx.group.entries.length;
  readonly confirming = signal(false);

  close(): void {
    this.ref.close();
  }

  async save(): Promise<void> {
    const entryIds = this.ctx.group.entries.map((e) => e.id);
    try {
      await this.entries.updateGroup(entryIds, {
        description: this.desc(),
        projectId: this.projectId(),
        tagIds: this.tagIds(),
      });
      await this.store.refresh();
    } catch (err) {
      // the dialog stays open on failure; the toast is the user-visible cue
      reportFailure("Save failed", err);
      return;
    }
    this.ref.close();
  }

  async confirmDelete(): Promise<void> {
    const entryIds = this.ctx.group.entries.map((e) => e.id);
    try {
      const ok = await this.jiraSync.guardedDelete(entryIds, () =>
        this.entries.deleteGroup(entryIds),
      );
      if (ok) {
        await this.store.refresh();
        this.ref.close();
        return;
      }
    } catch (err) {
      reportFailure("Delete failed", err);
      return;
    }
    this.confirming.set(false);
  }
}
