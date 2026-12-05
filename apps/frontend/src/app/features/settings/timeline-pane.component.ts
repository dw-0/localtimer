import { Component, inject, signal } from "@angular/core";
import { HlmCheckbox } from "@spartan-ng/helm/checkbox";
import { HlmLabel } from "@spartan-ng/helm/label";
import { AppSettings } from "./app-settings";
import { RoundingSection } from "./rounding-section.component";

/** The settings dialog's Timeline pane: the core working window, weekend
 *  visibility, and the rounding section. */
@Component({
  selector: "app-timeline-pane",
  host: { class: "flex min-w-0 flex-col gap-4" },
  imports: [HlmCheckbox, HlmLabel, RoundingSection],
  templateUrl: "./timeline-pane.component.html",
})
export class TimelinePane {
  readonly s = inject(AppSettings);
  /** Validation message for the core time inputs; null when consistent. */
  readonly coreError = signal<string | null>(null);

  onCoreTime(which: "start" | "end", e: Event): void {
    const value = (e.target as HTMLInputElement).value;
    const ok = this.s.setCoreTimes(
      which === "start" ? value : this.s.coreStart(),
      which === "end" ? value : this.s.coreEnd(),
    );
    this.coreError.set(ok ? null : "Start must be before end");
  }

  onWeekend(checked: boolean): void {
    this.s.setWeekendVisible(checked);
  }
}
