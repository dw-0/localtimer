import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideCheck,
  lucidePlus,
  lucideSearch,
  lucideTicket,
  lucideTrash2,
} from "@ng-icons/lucide";
import { injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogHeader, HlmDialogTitle } from "@spartan-ng/helm/dialog";
import {
  HlmEmpty,
  HlmEmptyDescription,
  HlmEmptyTitle,
} from "@spartan-ng/helm/empty";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmLabel } from "@spartan-ng/helm/label";
import { Project, Tag } from "../../data/domain";
import { ProjectsService } from "../../data/projects.service";
import { RefKind } from "../../data/reference-table";
import { TagsService } from "../../data/tags.service";
import { TimeStore } from "../../data/time-store";
import { ColorPicker } from "./color-picker.component";
import { reportFailure, safeRun } from "./errors";

/** What the opener (timer header) passes to the dialog. */
export interface ReferenceManagerContext {
  kind: RefKind;
}

/**
 * The description id this dialog renders. The opener passes it as
 * `ariaDescribedBy` because hlmDialogDescription and the CDK container both
 * write aria-describedby (NG0100), so the description is a plain element.
 */
export const REFERENCE_MANAGER_DESCRIPTION_ID = "reference-manager-description";

type RefItem = Tag | Project;

/** The only per-kind differences: wording. */
const CONFIG: Record<
  RefKind,
  {
    title: string;
    placeholder: string;
    empty: string;
    noun: string;
    duplicate: string;
  }
> = {
  tags: {
    title: "Tags",
    placeholder: "New tag",
    empty: "No tags yet — create one above.",
    noun: "tag",
    duplicate: "A tag with that label already exists.",
  },
  projects: {
    title: "Projects",
    placeholder: "New project",
    empty: "No projects yet — create one above.",
    noun: "project",
    duplicate: "A project with that name already exists.",
  },
};

@Component({
  selector: "app-reference-manager-dialog",
  host: { class: "min-w-0" },
  providers: [
    provideIcons({
      lucidePlus,
      lucideSearch,
      lucideCheck,
      lucideTrash2,
      lucideTicket,
    }),
  ],
  imports: [
    NgIcon,
    HlmButton,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmEmpty,
    HlmEmptyDescription,
    HlmEmptyTitle,
    HlmInput,
    HlmLabel,
    ColorPicker,
  ],
  templateUrl: "./reference-manager-dialog.component.html",
})
export class ReferenceManagerDialog {
  readonly ctx = injectBrnDialogContext<ReferenceManagerContext>();
  private readonly tagsService = inject(TagsService);
  private readonly projectsService = inject(ProjectsService);
  readonly store = inject(TimeStore);

  readonly cfg = CONFIG[this.ctx.kind];
  readonly descriptionId = REFERENCE_MANAGER_DESCRIPTION_ID;
  /** The two services have identical surfaces, so every handler goes through this. */
  readonly svc = computed(() =>
    this.ctx.kind === "tags" ? this.tagsService : this.projectsService,
  );
  readonly items = computed<RefItem[]>(() =>
    this.ctx.kind === "tags" ? this.store.tags() : this.store.projects(),
  );

  readonly newLabel = signal("");
  readonly error = signal("");
  private readonly counts = signal<Record<number, number>>({});
  readonly query = signal("");
  readonly selectedId = signal<number | null>(null);
  readonly renameValue = signal("");
  readonly confirming = signal(false);

  readonly visible = computed(() => {
    const q = this.query().toLowerCase();
    return this.items().filter((x) =>
      this.displayName(x).toLowerCase().includes(q),
    );
  });
  readonly selected = computed(
    () => this.items().find((x) => x.id === this.selectedId()) ?? null,
  );
  readonly renameDirty = computed(() => {
    const item = this.selected();
    if (!item) return false;
    const name = this.renameValue().trim();
    return name !== "" && name !== this.displayName(item);
  });

  constructor() {
    safeRun("Failed to load references", () => this.reload());
  }

  displayName(item: RefItem): string {
    return "label" in item ? item.label : item.name;
  }

  /** The creating Jira field id for a rule-created tag, or null. */
  sourceField(item: RefItem): string | null {
    return "sourceField" in item ? (item.sourceField ?? null) : null;
  }

  /**
   * Rule-created tags (a non-null `sourceField`) keep the spelling the rule
   * chose: the rule is the source of truth and never mutates its tags, so the
   * rename affordance is hidden. Color stays editable, delete stays allowed.
   */
  readonly renameLocked = computed(() => {
    const item = this.selected();
    return item ? this.sourceField(item) !== null : false;
  });

  provenanceHint(item: RefItem): string {
    return `Created by Jira rule (${this.sourceField(item)})`;
  }

  usage(id: number): number {
    return this.counts()[id] ?? 0;
  }

  /** Reloads the store (reference data for every view) and this dialog's usage counts. */
  async reload(): Promise<void> {
    const counts = await this.svc().usageCounts();
    await this.store.refresh();
    this.counts.set(counts);
  }

  async create(): Promise<void> {
    const name = this.newLabel().trim();
    if (!name) return;
    try {
      await this.svc().create(name);
      this.newLabel.set("");
      this.error.set("");
      await this.reload();
    } catch {
      this.error.set(this.cfg.duplicate);
    }
  }

  /** Changing selection resets the rename field and any pending delete confirm. */
  select(id: number): void {
    this.selectedId.set(id);
    this.confirming.set(false);
    const item = this.items().find((x) => x.id === id);
    this.renameValue.set(item ? this.displayName(item) : "");
  }

  revertRename(): void {
    const item = this.selected();
    if (item) this.renameValue.set(this.displayName(item));
  }

  async commitRename(): Promise<void> {
    const item = this.selected();
    if (!item || this.renameLocked()) return;
    const name = this.renameValue().trim();
    if (!name || name === this.displayName(item)) return;
    try {
      await this.svc().rename(item.id, name);
      this.error.set("");
      // rename changes labels the entry list renders
      await this.reload();
    } catch {
      this.error.set(this.cfg.duplicate);
    }
  }

  askDelete(): void {
    this.confirming.set(true);
  }

  async setColor(id: number, color: string | null): Promise<void> {
    if (!color) return;
    try {
      await this.svc().setColor(id, color);
      await this.reload();
    } catch (err) {
      reportFailure("Update failed", err);
    }
  }

  async confirmDelete(): Promise<void> {
    const item = this.selected();
    if (!item) return;
    try {
      await this.svc().remove(item.id);
      this.confirming.set(false);
      this.selectedId.set(null);
      this.error.set("");
      // deletion unrefs entries the list renders
      await this.reload();
    } catch (err) {
      reportFailure("Delete failed", err);
    }
  }
}
