// ponytail: throwaway showcase — variant switcher, merged into each view's
// toolbar row as quiet ghost buttons (house idiom; active = secondary fill).
import { Component, input, output } from "@angular/core";
import { HlmButton } from "@spartan-ng/helm/button";
import { TIMELINE_VARIANTS, type TimelineVariant } from "./timeline";

@Component({
  selector: "app-variant-switcher",
  imports: [HlmButton],
  template: `
    <div class="flex items-center gap-0.5">
      @for (v of variants; track v.key) {
        <button
          hlmBtn
          variant="ghost"
          size="sm"
          [class]="
            variant() === v.key
              ? 'bg-secondary text-foreground'
              : 'text-muted-foreground'
          "
          [attr.aria-pressed]="variant() === v.key"
          (click)="switched.emit(v.key)">
          {{ v.label }}
        </button>
      }
    </div>
  `,
})
export class VariantSwitcher {
  readonly variants = TIMELINE_VARIANTS;
  readonly variant = input.required<TimelineVariant>();
  readonly switched = output<TimelineVariant>();
}
