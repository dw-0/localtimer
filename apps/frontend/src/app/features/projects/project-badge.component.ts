import { Component, input } from "@angular/core";
import { HlmBadge } from "@spartan-ng/helm/badge";
import { Project } from "../../../data/domain";

/** The project chip: colored dot + name in the project color. One definition, used in the entry list and the project picker. */
@Component({
  selector: "app-project-badge",
  imports: [HlmBadge],
  template: `
    <span
      hlmBadge
      variant="outline"
      class="h-7! rounded-md! px-2.5! text-xs"
      [style.color]="project().color ?? null">
      <span
        class="size-2 shrink-0 rounded-full"
        [style.background]="project().color"></span>
      {{ project().name }}
    </span>
  `,
})
export class ProjectBadge {
  readonly project = input.required<Project>();
}
