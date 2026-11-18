import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  runInInjectionContext,
  signal,
  viewChild,
} from "@angular/core";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmLabel } from "@spartan-ng/helm/label";
import { ProjectsService } from "../../data/projects.service";
import { RefKind } from "../../data/reference-table";
import { TagsService } from "../../data/tags.service";
import { TimeStore } from "../../data/time-store";
import { reportFailure } from "./errors";

/** What the opener passes: which reference kind, and the entry to attach it to. */
export interface ReferenceCreateContext {
  kind: RefKind;
  /** Invoked with the created (or reused) reference id so the opener can attach it. */
  onCreated: (id: number) => Promise<void> | void;
}

/** Per-kind wording only; behavior is identical for tags and projects. */
const CONFIG: Record<
  RefKind,
  { title: string; placeholder: string; label: string }
> = {
  tags: { title: "New tag", placeholder: "Tag name", label: "Tag" },
  projects: {
    title: "New project",
    placeholder: "Project name",
    label: "Project",
  },
};

/**
 * The one lightweight "create a tag or project" prompt, opened from the
 * entry right-click menu. Deliberately not the regular edit dialog: a single
 * focused name field that creates the reference (reusing a same-spelling
 * one, like the pickers do) and hands its id back to the opener.
 */
@Component({
  selector: "app-reference-create-dialog",
  host: { class: "min-w-0" },
  imports: [
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmLabel,
  ],
  template: `
    <div class="flex min-w-0 flex-col gap-4">
      <hlm-dialog-header>
        <div hlmDialogTitle>{{ cfg().title }}</div>
      </hlm-dialog-header>
      <label class="flex min-w-0 flex-col gap-1.5 text-sm">
        <span hlmLabel>{{ cfg().label }}</span>
        <input
          #nameInput
          hlmInput
          autocomplete="off"
          autocorrect="off"
          class="h-8 w-full min-w-0"
          [placeholder]="cfg().placeholder"
          [attr.aria-label]="cfg().label + ' name'"
          [value]="name()"
          (input)="name.set($any($event.target).value)"
          (keydown.enter)="create()"
          (keydown.escape)="close()" />
      </label>
      <hlm-dialog-footer>
        <div class="flex-1"></div>
        <button hlmBtn variant="outline" size="sm" (click)="close()">
          Cancel
        </button>
        <button hlmBtn size="sm" [disabled]="!canCreate()" (click)="create()">
          Create
        </button>
      </hlm-dialog-footer>
    </div>
  `,
})
export class ReferenceCreateDialog {
  private readonly ref = inject(BrnDialogRef<void>);
  readonly ctx = injectBrnDialogContext<ReferenceCreateContext>();
  readonly store = inject(TimeStore);
  private readonly tagsService = inject(TagsService);
  private readonly projectsService = inject(ProjectsService);
  private readonly injector = inject(Injector);

  readonly cfg = computed(() => CONFIG[this.ctx.kind]);
  readonly name = signal("");
  readonly canCreate = computed(() => this.name().trim() !== "");
  private readonly nameInput =
    viewChild<ElementRef<HTMLInputElement>>("nameInput");

  constructor() {
    // `autofocus` in a template is ignored (set after insertion); focus the
    // freshly rendered input explicitly so typing can start immediately.
    runInInjectionContext(this.injector, () =>
      afterNextRender(() => {
        const r = this.nameInput();
        const el =
          r instanceof HTMLElement
            ? (r as unknown as HTMLInputElement)
            : r?.nativeElement;
        el?.focus();
        el?.select();
      }),
    );
  }

  close(): void {
    this.ref.close();
  }

  async create(): Promise<void> {
    const label = this.name().trim();
    if (!label) return;
    let id: number;
    try {
      id = await this.createOrReuse(label);
    } catch (err) {
      reportFailure("Save failed", err);
      return;
    }
    // Awaiting lets the opener finish the entry update + store refresh before the dialog goes away.
    try {
      await this.ctx.onCreated(id);
    } catch (err) {
      // the dialog stays open on failure; the toast is the user-visible cue
      reportFailure("Save failed", err);
      return;
    }
    this.ref.close();
  }

  /** Reuse a same-spelling reference instead of hitting the UNIQUE constraint. */
  private async createOrReuse(label: string): Promise<number> {
    const isTag = this.ctx.kind === "tags";
    const existing = isTag
      ? this.store
          .tags()
          .find((t) => t.label.toLowerCase() === label.toLowerCase())
      : this.store
          .projects()
          .find((p) => p.name.toLowerCase() === label.toLowerCase());
    if (existing) return existing.id;
    const created = isTag
      ? await this.tagsService.create(label)
      : await this.projectsService.create(label);
    return created.id;
  }
}
