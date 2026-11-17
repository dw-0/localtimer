import {
  Component,
  computed,
  input,
  model,
  output,
  signal,
  viewChild,
  type ElementRef,
} from "@angular/core";
import { TimeEntry } from "../../data/domain";
import { normalizeJiraKey } from "../../data/jira-key";
import { JiraKeyValidation } from "../../data/jira.service";
import { keySuggestions } from "../features/timer/jira-key-suggestions";

/**
 * The one interaction layer for Jira-key autocomplete: input + list +
 * keyboard, same mechanism as the description suggestions but suggesting
 * keys only (unique existing keys, substring match, most recent first,
 * max 10). Picks and Enters emit the UPPERCASE-normalized key, ready to
 * apply. The host decides what Enter/Escape/blur mean:
 *  - `pick`      — a row was clicked; the component closes the list first
 *  - `enter`     — the highlighted key when the list is open, else null
 *  - `escape`    — only when the list was already closed
 *  - `inputBlur` — focus left the input
 */
@Component({
  selector: "app-jira-key-suggestion",
  template: `
    <div class="relative min-w-0">
      <input
        #input
        type="text"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="characters"
        spellcheck="false"
        [class]="inputClass()"
        [class.border-destructive]="invalid()"
        [attr.data-spartan-invalid]="invalid() ? 'true' : null"
        [placeholder]="placeholder()"
        [attr.aria-label]="ariaLabel() || null"
        [value]="text()"
        [disabled]="disabled()"
        (input)="onInput($event)"
        (focus)="onFocus()"
        (blur)="onBlur()"
        (keydown)="onKeydown($event)"
        (click)="onInputClick($event)" />
      @if (showSuggestions()) {
        <ul
          role="listbox"
          class="absolute top-full left-0 z-50 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-popover text-popover-foreground shadow-md">
          @for (k of suggestions(); let i = $index; track k) {
            <li
              [attr.role]="'option'"
              [attr.aria-selected]="i === activeSuggestion()">
              <button
                type="button"
                class="w-full px-3 py-2 text-left text-sm tabular-nums hover:bg-muted"
                [class.bg-muted]="i === activeSuggestion()"
                (mousedown)="$event.preventDefault()"
                (click)="pickAt(i, k); $event.stopPropagation()">
                {{ k }}
              </button>
            </li>
          }
        </ul>
      } @else if (validation(); as v) {
        <div
          class="absolute top-full left-0 z-40 mt-1 max-h-28 w-64 max-w-[80vw] overflow-hidden rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md">
          @switch (v.state) {
            @case ("checking") {
              <span class="text-muted-foreground">Checking…</span>
            }
            @case ("ok") {
              <span class="block break-words">
                {{ v.summary }}
                @if (v.status) {
                  <span class="text-muted-foreground"> · {{ v.status }}</span>
                }
              </span>
            }
            @case ("notfound") {
              <span class="text-destructive">Issue not found or no access</span>
            }
            @case ("error") {
              <span class="text-muted-foreground">No connection</span>
            }
          }
        </div>
      }
    </div>
  `,
})
export class JiraKeySuggestion {
  private readonly inputRef =
    viewChild.required<ElementRef<HTMLInputElement>>("input");

  /** Live text; the host binds it to its own state. */
  readonly text = model<string>("");
  /** The entry history to suggest keys from. */
  readonly history = input<TimeEntry[]>([]);
  readonly placeholder = input("");
  readonly ariaLabel = input("");
  /** Full styling for the plain <input>; no hidden base classes. */
  readonly inputClass = input("");
  /** Inline row editors swallow the click so the row-level handler never fires. */
  readonly stopClick = input(false);
  /** Non-empty and invalid: highlight the field (the host validates). */
  readonly invalid = input(false);
  /** Locked (non-editable): a synced entry's key — change it by removing the link first. */
  readonly disabled = input(false);
  /**
   * The on-blur identity-check status to show under the field (ticket 05):
   * the resolved ticket's summary + status, "not found", or a connection
   * error. Null = no status — the offline inline row leaves it null, so it
   * renders nothing there.
   */
  readonly validation = input<JiraKeyValidation | null>(null);

  readonly pick = output<string>();
  readonly enter = output<string | null>();
  readonly escape = output<void>();
  readonly inputBlur = output<void>();

  private readonly focused = signal(false);
  /** Value at focus time; the list opens on a real change only, not on
   *  focusing an input that already holds a matching key. */
  private baseline = "";
  readonly activeSuggestion = signal(0);
  readonly suggestions = computed(() =>
    keySuggestions(this.text(), this.history()),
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
    } else if (e.key === "Enter") {
      this.enter.emit(
        this.showSuggestions()
          ? (normalizeJiraKey(this.suggestions()[this.activeSuggestion()]) ??
              this.suggestions()[this.activeSuggestion()])
          : null,
      );
    }
  }

  onInputClick(e: MouseEvent): void {
    if (this.stopClick()) e.stopPropagation();
  }

  pickAt(i: number, k: string): void {
    this.activeSuggestion.set(i);
    this.closeList();
    this.pick.emit(normalizeJiraKey(k) ?? k);
  }
}
