import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideRefreshCw } from "@ng-icons/lucide";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmCheckbox } from "@spartan-ng/helm/checkbox";
import { HlmLabel } from "@spartan-ng/helm/label";
import { RoundingService } from "../../../data/rounding.service";
import { TimeStore } from "../../../data/time-store";
import { reportFailure } from "../../shared/errors";
import { AppSettings } from "./app-settings";

/**
 * The rounding controls: the billable increment, its mode, and the manual
 * full sweep. The sweep is a batch write over every entry in the database —
 * including ones outside the loaded window — so it refreshes the store
 * afterwards instead of patching the rows it can see.
 */
@Component({
  selector: "app-rounding-section",
  imports: [NgIcon, HlmButton, HlmCheckbox, HlmLabel],
  providers: [provideIcons({ lucideRefreshCw })],
  templateUrl: "./rounding-section.component.html",
})
export class RoundingSection {
  readonly s = inject(AppSettings);
  private readonly rounding = inject(RoundingService);
  private readonly store = inject(TimeStore);

  /** The preset increments offered by the picker; anything else is "custom". */
  readonly incrementPresets = [5, 10, 15, 30, 60];
  /** The select's value: the current increment when it matches a preset, else "custom". */
  readonly incrementSelectValue = computed(() =>
    this.incrementPresets.includes(this.s.roundingIncrement())
      ? String(this.s.roundingIncrement())
      : "custom",
  );
  /** True while the "Recompute all" sweep is running. */
  readonly recomputing = signal(false);

  /** Whether a preset option is the currently selected one (for [selected]). */
  isPresetSelected(p: number): boolean {
    return this.incrementSelectValue() === String(p);
  }

  onEnabled(enabled: boolean): void {
    this.s.setRoundingEnabled(enabled);
  }

  /** Preset pick: persist it. "Custom…" leaves the value to the number input. */
  onIncrement(e: Event): void {
    const v = (e.target as HTMLSelectElement).value;
    if (v === "custom") return;
    this.s.setRoundingIncrement(Number(v));
  }

  onCustomIncrement(e: Event): void {
    this.s.setRoundingIncrement(Number((e.target as HTMLInputElement).value));
  }

  onMode(e: Event): void {
    const v = (e.target as HTMLSelectElement).value;
    if (v === "up" || v === "down" || v === "nearest") {
      this.s.setRoundingMode(v);
    }
  }

  /**
   * The manual full sweep (ticket 03): recompute billed for every entry under
   * the current rate, refresh the store so the stale markers clear, and toast
   * the count touched. Disabled while running.
   */
  onRecomputeAll(): void {
    if (this.recomputing()) return;
    this.recomputing.set(true);
    void this.rounding
      .recomputeAll()
      .then(async (n) => {
        await this.store.refresh();
        toast.success(`Recomputed billed time for ${n} entries`);
      })
      .catch((err) => reportFailure("Recompute failed", err))
      .finally(() => this.recomputing.set(false));
  }
}
