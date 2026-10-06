import {
  Component,
  computed,
  ElementRef,
  inject,
  signal,
  ViewChild,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucidePlus, lucideTrash2 } from "@ng-icons/lucide";
import { injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmBadge } from "@spartan-ng/helm/badge";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogHeader, HlmDialogTitle } from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmItem, HlmItemActions, HlmItemContent } from "@spartan-ng/helm/item";
import { Project, Tag } from "../../data/domain";
import { ProjectsService } from "../../data/projects.service";
import { RefKind } from "../../data/reference-table";
import { TagsService } from "../../data/tags.service";
import { TimeStore } from "../../data/time-store";
import { ColorPicker } from "./color-picker.component";

/** What the opener (timer header) passes to the dialog. */
export interface ReferenceManagerContext {
  kind: RefKind;
}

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
  templateUrl: "./reference-manager-dialog.component.html",
})
export class ReferenceManagerDialog {
  readonly ctx = injectBrnDialogContext<ReferenceManagerContext>();
  private readonly tagsService = inject(TagsService);
  private readonly projectsService = inject(ProjectsService);
  readonly store = inject(TimeStore);

  readonly cfg = CONFIG[this.ctx.kind];
  /** The two services have identical surfaces, so every handler goes through this. */
  readonly svc = computed(() =>
    this.ctx.kind === "tags" ? this.tagsService : this.projectsService,
  );
  readonly items = computed<RefItem[]>(() =>
    this.ctx.kind === "tags" ? this.store.tags() : this.store.projects(),
  );

  displayName(item: RefItem): string {
    return "label" in item ? item.label : item.name;
  }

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
    return `${n} ${n === 1 ? "entry" : "entries"} for this ${this.cfg.noun}`;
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

  startRename(item: RefItem): void {
    this.renamingId.set(item.id);
    this.renameValue.set(this.displayName(item));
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
    const name = this.renameValue().trim();
    const old = this.items().find((x) => x.id === id);
    this.renamingId.set(null);
    if (!old || !name || name === this.displayName(old)) return;
    try {
      await this.svc().rename(id, name);
      this.error.set("");
      // rename changes labels the entry list renders
      await this.reload();
    } catch {
      this.error.set(this.cfg.duplicate);
    }
  }

  askDelete(id: number): void {
    this.confirmId.set(id);
  }

  async setColor(id: number, color: string | null): Promise<void> {
    if (!color) return;
    await this.svc().setColor(id, color);
    await this.reload();
  }

  async confirmDelete(id: number): Promise<void> {
    await this.svc().remove(id);
    this.confirmId.set(null);
    this.error.set("");
    // deletion unrefs entries the list renders
    await this.reload();
  }
}
