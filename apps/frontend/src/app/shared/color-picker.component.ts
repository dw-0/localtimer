import {
  Component,
  computed,
  input,
  model,
  OnDestroy,
  signal,
} from "@angular/core";
import { ColorAdjustmentControlsComponent } from "@sim/color-picker/color-adjustment-controls.component";
import { ColorAreaComponent } from "@sim/color-picker/color-area.component";
import { ColorPickerComponent } from "@sim/color-picker/color-picker.component";
import { ColorPresetsComponent } from "@sim/color-picker/color-presets.component";
import { HlmPopoverImports } from "@spartan-ng/helm/popover";
import { PALETTE } from "../../data/reference-table";

/**
 * Square color swatch trigger; opens the simui color picker (area +
 * hue/alpha sliders + presets). Selections apply live (debounced) while
 * the picker is open, so the swatch updates in real time and closing the
 * popover just flushes the last change.
 */
@Component({
  selector: "app-color-picker",
  host: { class: "shrink-0" },
  imports: [
    HlmPopoverImports,
    ColorPickerComponent,
    ColorAreaComponent,
    ColorAdjustmentControlsComponent,
    ColorPresetsComponent,
  ],
  template: `
    <hlm-popover sideOffset="4" align="start" (stateChanged)="onState($event)">
      <button
        hlmPopoverTrigger
        type="button"
        class="block size-6 shrink-0 rounded-md border border-white/15 transition outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        [style.background]="swatch()"
        [title]="'Change color' + (label() ? ' of ' + label() : '')"
        [attr.aria-label]="
          'Choose color' + (label() ? ' for ' + label() : '')
        "></button>
      <hlm-popover-content
        *hlmPopoverPortal
        class="app-sim-color bg-transparent p-0 shadow-none ring-0">
        <sim-color-picker
          [value]="draft()"
          (valueChange)="onValue($event)"
          [presets]="presets">
          <sim-color-area />
          <sim-color-adjustment-controls [showEyeDropper]="false" />
          <sim-color-presets label="Presets" />
        </sim-color-picker>
      </hlm-popover-content>
    </hlm-popover>
  `,
})
export class ColorPicker implements OnDestroy {
  readonly color = model<string | null>(null);
  readonly label = input("");
  readonly presets = PALETTE;

  protected readonly open = signal(false);
  protected readonly draft = signal<string>(PALETTE[0]);
  protected readonly swatch = computed(() =>
    this.open() ? this.draft() : (this.color() ?? "transparent"),
  );

  private timer?: ReturnType<typeof setTimeout>;

  onState(state: string): void {
    this.open.set(state === "open");
    if (state === "open") {
      const c = this.color();
      if (c) this.draft.set(c);
    } else {
      clearTimeout(this.timer);
      this.commit();
    }
  }

  onValue(value: string): void {
    this.draft.set(value);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.commit(), 400);
  }

  commit(): void {
    if (this.draft() !== this.color()) this.color.set(this.draft());
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
  }
}
