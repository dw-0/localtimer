import { Component, input, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideX } from "@ng-icons/lucide";
import { HlmBadge } from "@spartan-ng/helm/badge";
import { Project } from "../../../data/domain";

/** The project chip: colored dot + name in the project color. One definition, used in the entry list and the project picker. */
@Component({
  selector: "app-project-badge",
  providers: [provideIcons({ lucideX })],
  imports: [HlmBadge, NgIcon],
  template: `
    <span
      hlmBadge
      variant="outline"
      class="[class.px-2.5!]=!removable() [class.pr-1!]=removable() h-7! rounded-md! text-xs"
      [style.color]="project().color ?? null">
      <span
        class="size-2 shrink-0 rounded-full"
        [style.background]="project().color"></span>
      {{ project().name }}
      @if (removable()) {
        <button
          class="-mr-1 ml-0.5 inline-flex size-4 items-center justify-center rounded-full transition-colors hover:bg-foreground/10"
          [attr.aria-label]="'Remove project ' + project().name"
          (click)="$event.stopPropagation(); remove.emit()">
          <ng-icon name="lucideX" class="size-3" />
        </button>
      }
    </span>
  `,
})
export class ProjectBadge {
  readonly project = input.required<Project>();
  readonly removable = input(false);
  readonly remove = output();
}
