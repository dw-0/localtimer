import {
  Component,
  computed,
  inject,
  input,
  model,
  output,
  signal,
  viewChild,
  type ElementRef,
} from "@angular/core";
import { TimeEntry } from "../../data/domain";
import { TimeStore } from "../../data/time-store";
import { ProjectBadge } from "../features/projects/project-badge.component";
import { TagChip } from "../features/tags/tag-chip.component";
import {
  describeSuggestions,
  type Suggestion,
} from "../features/timer/description-suggestions";

/**
 * The vendored HlmInput's class list (spartan-ui/input), exported because the
 * component renders a plain <input>: helm-look hosts pass it as inputClass.
 */
export const HLM_INPUT_CLASS =
  "dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 data-[matches-spartan-invalid=true]:ring-destructive/20 dark:data-[matches-spartan-invalid=true]:ring-destructive/40 data-[matches-spartan-invalid=true]:border-destructive dark:data-[matches-spartan-invalid=true]:border-destructive/50 disabled:bg-input/50 dark:disabled:bg-input/80 h-8 rounded-lg border bg-transparent px-2.5 py-1 text-base transition-colors file:h-6 file:text-sm file:font-medium focus-visible:ring-3 data-[matches-spartan-invalid=true]:ring-3 md:text-sm file:text-foreground placeholder:text-muted-foreground w-full min-w-0 outline-none file:inline-flex file:border-0 file:bg-transparent disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50";

/**
 * The one interaction layer for description autocomplete: input + list +
 * keyboard. The timer header, the entry list's inline edit and the entry
 * edit dialog used to each carry a copy with subtly different Enter/Escape
 * semantics; the host decides what the keys mean:
 *  - `pick`   — a row was clicked; the component closes the list after
 *               applying it (the clicked row is highlighted first, so the
 *               header's documented click-vs-Enter asymmetry survives)
 *  - `enter`  — the highlighted suggestion when the list is open, else null
 *  - `escape` — only when the list was already closed; open, the component
 *               closes the list itself
 *  - `inputBlur` — focus left the input (commit-or-not is the host's call)
 */
@Component({
  selector: "app-desc-suggestion",
  imports: [ProjectBadge, TagChip],
  template: `
    <div class="relative min-w-0">
      @if (multiline()) {
        <!-- textarea: Enter inserts a newline (no enter emit), arrows still
             navigate the open suggestion list -->
        <textarea
          #input
          rows="3"
          [class]="fieldClass()"
          [placeholder]="placeholder()"
          [attr.aria-label]="ariaLabel() || null"
          [value]="text()"
          (input)="onInput($event)"
          (focus)="onFocus()"
          (blur)="onBlur()"
          (keydown)="onKeydown($event)"
          (click)="onInputClick($event)">
        </textarea>
      } @else {
        <input
          #input
          autocomplete="off"
          autocorrect="off"
          [class]="fieldClass()"
          [placeholder]="placeholder()"
          [attr.aria-label]="ariaLabel() || null"
          [value]="text()"
          (input)="onInput($event)"
          (focus)="onFocus()"
          (blur)="onBlur()"
          (keydown)="onKeydown($event)"
          (click)="onInputClick($event)" />
      }
      @if (showSuggestions()) {
        <ul
          role="listbox"
          class="absolute top-full left-0 z-50 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-popover text-popover-foreground shadow-md">
          @for (
            s of suggestions();
            track s.description +
              "\\u0000" +
              (s.projectId ?? 0) +
              "\\u0000" +
              (s.jiraKey ?? "");
            let i = $index
          ) {
            <li
              [attr.role]="'option'"
              [attr.aria-selected]="i === activeSuggestion()">
              <button
                type="button"
                class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
                [class.bg-muted]="i === activeSuggestion()"
                (mousedown)="$event.preventDefault()"
                (click)="pickAt(i, s); $event.stopPropagation()">
                <span class="min-w-0 flex-1 truncate">{{ s.description }}</span>
                <span class="flex shrink-0 flex-wrap items-center gap-1">
                  @if (showJiraKey() && s.jiraKey) {
                    <span
                      class="rounded bg-muted px-1.5 py-0.5 text-xs font-medium tabular-nums">
                      {{ s.jiraKey }}
                    </span>
                  }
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
      }
    </div>
  `,
})
export class DescriptionSuggestion {
  readonly store = inject(TimeStore);
  private readonly inputRef =
    viewChild.required<ElementRef<HTMLInputElement | HTMLTextAreaElement>>(
      "input",
    );

  /** Live text; the host binds it to its own state. */
  readonly text = model<string>("");
  readonly history = input<TimeEntry[]>([]);
  readonly placeholder = input("");
  readonly ariaLabel = input("");
  /** Full styling for the plain <input>; no hidden base classes. */
  readonly inputClass = input("");
  /** Dialogs only: render a textarea; Enter inserts a newline. */
  readonly multiline = input(false);
  /** The host's class list, with the fixed `h-*` swapped for an auto-growing
   *  box when multiline (class order in the stylesheet, not the attribute,
   *  decides the winner, so the height can't be overridden by appending). */
  readonly fieldClass = computed(() => {
    const base = this.inputClass();
    if (!this.multiline()) return base;
    // bare h-8/h-9 tokens only: the (?<![\w:-]) lookbehind spares file:h-6,
    // min-h-24 etc. The class order in the stylesheet, not the attribute,
    // decides the winner, so the height can't be overridden by appending.
    return (
      base.replace(/(?<![\w:-])h-[\d.]+/g, "") + " min-h-24 resize-y"
    ).trim();
  });
  /** Jira mode on: a suggestion's key shows next to the project badge / tag chips. */
  readonly showJiraKey = input(false);
  /** Inline row editors swallow the click so the row-level handler never fires. */
  readonly stopClick = input(false);

  readonly pick = output<Suggestion>();
  readonly enter = output<Suggestion | null>();
  readonly escape = output<void>();
  readonly inputBlur = output<void>();

  private readonly focused = signal(false);
  /** Value at focus time; the list opens on a real change only, not on
   *  focusing an input that already holds a matching description. */
  private baseline = "";
  readonly activeSuggestion = signal(0);
  readonly suggestions = computed(() =>
    describeSuggestions(this.text(), this.history()),
  );
  readonly showSuggestions = computed(
    () =>
      this.focused() &&
      this.text() !== this.baseline &&
      this.suggestions().length > 0,
  );

  /** Focus + select; `autofocus` is ignored on dynamically inserted inputs. */
  focus(): void {
    const el = this.inputRef().nativeElement;
    el.focus();
    el.select();
  }

  /** Close the list without losing the input's focus. */
  closeList(): void {
    this.focused.set(false);
  }

  onInput(e: Event): void {
    this.text.set((e.target as HTMLInputElement).value);
    this.focused.set(true);
    this.activeSuggestion.set(0);
  }

  onFocus(): void {
    this.focused.set(true);
    this.baseline = this.text();
  }

  onBlur(): void {
    this.focused.set(false);
    this.inputBlur.emit();
  }

  onKeydown(e: KeyboardEvent): void {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!this.showSuggestions()) return;
      e.preventDefault();
      const n = this.suggestions().length;
      const d = e.key === "ArrowDown" ? 1 : -1;
      this.activeSuggestion.update((i) => (i + d + n) % n);
    } else if (e.key === "Escape") {
      if (this.showSuggestions()) this.closeList();
      else this.escape.emit();
    } else if (e.key === "Enter" && !this.multiline()) {
      // multiline: let the textarea insert the newline
      this.enter.emit(
        this.showSuggestions()
          ? this.suggestions()[this.activeSuggestion()]
          : null,
      );
    }
  }

  onInputClick(e: MouseEvent): void {
    if (this.stopClick()) e.stopPropagation();
  }

  pickAt(i: number, s: Suggestion): void {
    this.activeSuggestion.set(i);
    this.closeList();
    this.pick.emit(s);
  }
}
