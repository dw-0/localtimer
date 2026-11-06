import { Component, input, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideX } from "@ng-icons/lucide";
import { Tag } from "../../../data/domain";

/** The tag chip: colored label. One definition, used in the entry list and the tag picker. */
@Component({
  selector: "app-tag-chip",
  providers: [provideIcons({ lucideX })],
  imports: [NgIcon],
  template: `
    <span
      data-slot="tag-pill"
      class="inline-flex h-7 items-center gap-1 rounded-md border pl-2 text-[0.8rem] motion-safe:animate-tag-pill-in"
      [class.pr-2]="!removable()"
      [class.pr-1]="removable()"
      [style.background]="tag().color ? tag().color + '26' : null"
      [style.color]="tag().color"
      [style.borderColor]="tag().color ? tag().color + '40' : null">
      {{ tag().label }}
      @if (removable()) {
        <button
          class="-mr-0.5 inline-flex size-4 items-center justify-center rounded-full transition-colors hover:bg-foreground/10"
          [attr.aria-label]="'Remove tag ' + tag().label"
          (click)="$event.stopPropagation(); remove.emit()">
          <ng-icon name="lucideX" class="size-3" />
        </button>
      }
    </span>
  `,
})
export class TagChip {
  readonly tag = input.required<Tag>();
  readonly removable = input(false);
  readonly remove = output();
}
