import { Component, inject, input, output } from "@angular/core";
import { TimeStore } from "../../../data/time-store";
import { ProjectBadge } from "../projects/project-badge.component";
import { TagChip } from "../tags/tag-chip.component";
import type { Suggestion } from "../timer/description-suggestions";

/**
 * The header's description-autocomplete list, rendered below the inline
 * description inputs in the entry list: one row per unique (description,
 * project) match with its project + tags, the highlighted row marked.
 */
@Component({
  selector: "app-desc-suggestion-list",
  imports: [ProjectBadge, TagChip],
  template: `
    <ul
      role="listbox"
      class="absolute top-full left-0 z-50 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-popover text-popover-foreground shadow-md">
      @for (
        s of suggestions();
        track s.description + "\\u0000" + (s.projectId ?? 0);
        let i = $index
      ) {
        <li [attr.role]="'option'" [attr.aria-selected]="i === active()">
          <button
            type="button"
            class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
            [class.bg-muted]="i === active()"
            (mousedown)="$event.preventDefault()"
            (click)="
              picked.emit(s); $event.stopPropagation() // row click opens the edit dialog
            ">
            <span class="min-w-0 flex-1 truncate">{{ s.description }}</span>
            <span class="flex shrink-0 flex-wrap items-center gap-1">
              @if (s.projectId !== null) {
                <app-project-badge
                  [project]="store.projectDisplay(s.projectId)" />
              }
              @for (id of s.tagIds; track id) {
                <app-tag-chip [tag]="store.tagDisplay(id)" />
              }
            </span>
          </button>
        </li>
      }
    </ul>
  `,
})
export class DescriptionSuggestionList {
  readonly store = inject(TimeStore);
  readonly suggestions = input<Suggestion[]>([]);
  readonly active = input(0);
  readonly picked = output<Suggestion>();
}
