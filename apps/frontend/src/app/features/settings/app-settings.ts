import { computed, inject, Injectable, signal } from "@angular/core";
import { isBillableIncrement, RoundingMode } from "../../../data/rounding";
import {
  ACCENTS,
  parseCoreTimes,
  readStoredSettings,
  SETTINGS_DEFAULTS,
  writeSetting,
  type Accent,
  type Theme,
  type TimelineVariant,
} from "../../../data/settings-codec";
import { SettingsService } from "../../../data/settings.service";
import { safeRun } from "../../shared/errors";
import { timeToSec, type TimeWindow } from "../timeline/timeline";

export type { Accent, Theme, TimelineVariant };

const ACCENT_PRESENTATION: Record<Accent, { label: string; swatch: string }> = {
  ember: { label: "Ember", swatch: "#f59e0b" },
  moss: { label: "Moss", swatch: "#22c55e" },
  sky: { label: "Sky", swatch: "#3b82f6" },
  slate: { label: "Slate", swatch: "#a1a1aa" },
};

/** Keys come from the codec, labels and swatches are a view concern. */
export const ACCENT_OPTIONS: {
  value: Accent;
  label: string;
  swatch: string;
}[] = ACCENTS.map((value) => ({ value, ...ACCENT_PRESENTATION[value] }));

/** OS dark-mode query; `system` follows it, light/dark override it. */
const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * Reactive view over the `settings` table: loaded at startup, persisted
 * on change. Constructed at bootstrap (AppComponent), so the persisted
 * theme applies on every launch. Stored values are decoded by
 * `data/settings-codec`; what stays here is the DOM and the signals.
 */
@Injectable({ providedIn: "root" })
export class AppSettings {
  private readonly settings = inject(SettingsService);
  private readonly media = window.matchMedia(DARK_QUERY);

  readonly theme = signal<Theme>(SETTINGS_DEFAULTS.theme);
  readonly accent = signal<Accent>(SETTINGS_DEFAULTS.accent);
  readonly timelineVariant = signal<TimelineVariant>(
    SETTINGS_DEFAULTS.timelineVariant,
  );
  readonly coreStart = signal<string>(SETTINGS_DEFAULTS.coreStart);
  readonly coreEnd = signal<string>(SETTINGS_DEFAULTS.coreEnd);
  readonly weekendVisible = signal(SETTINGS_DEFAULTS.weekendVisible);
  /** Jira mode: an optional ticket key shown before the description. */
  readonly jiraMode = signal(SETTINGS_DEFAULTS.jiraMode);
  /** Jira instance root (https://...); the backend appends /rest/api/2.
   *  Deliberately empty by default: the input is not prefilled with a company
   *  instance, it shows a generic placeholder until the user types their own. */
  readonly jiraBase = signal(SETTINGS_DEFAULTS.jiraBase);
  /** Time rounding (ticket 03): round tracked time to a billable increment. */
  readonly roundingEnabled = signal(SETTINGS_DEFAULTS.roundingEnabled);
  /** The billable increment in minutes (integer > 0). */
  readonly roundingIncrement = signal(SETTINGS_DEFAULTS.roundingIncrement);
  /** How the increment is applied: up / down / nearest. */
  readonly roundingMode = signal(SETTINGS_DEFAULTS.roundingMode);
  /** Tag-report chip selection (click order); persisted across dialog opens. */
  readonly tagReportTags = signal<number[]>(SETTINGS_DEFAULTS.tagReportTags);
  /** Tag-report project scope (0 = all projects); persisted. */
  readonly tagReportProject = signal<number>(
    SETTINGS_DEFAULTS.tagReportProject,
  );

  /** Tag-report groups folded shut, persisted like the selection. */
  readonly tagReportCollapsed = signal<number[]>(
    SETTINGS_DEFAULTS.tagReportCollapsed,
  );

  /** Decimal-hours display in the tag report, persisted. */
  readonly tagReportDecimal = signal<boolean>(
    SETTINGS_DEFAULTS.tagReportDecimal,
  );
  /** True once the first settings read has finished (or failed). */
  readonly loaded = signal(false);
  /** Core working time in day-local seconds. */
  readonly coreWindow = computed<TimeWindow>(() => ({
    startSec: timeToSec(this.coreStart()),
    endSec: timeToSec(this.coreEnd()),
  }));

  constructor() {
    this.media.addEventListener("change", () => this.applyTheme());
    // First paint follows the OS theme immediately; the stored value corrects
    // it once the async load resolves, so a saved `dark` user never flashes light.
    this.applyTheme();
    safeRun("Failed to load settings", async () => {
      await this.load();
      this.loaded.set(true);
    });
  }

  setTheme(theme: Theme): void {
    this.theme.set(theme);
    this.applyTheme();
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "theme", theme),
    );
  }

  setAccent(accent: Accent): void {
    this.accent.set(accent);
    this.applyAccent();
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "accent", accent),
    );
  }

  setTimelineVariant(variant: TimelineVariant): void {
    this.timelineVariant.set(variant);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "timelineVariant", variant),
    );
  }

  /** Persists the tag-report selection; the order is the chip numbering. */
  setTagReportTags(ids: number[]): void {
    this.tagReportTags.set(ids);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "tagReportTags", ids),
    );
  }

  /** Persists the tag-report project scope; 0 = all projects. */
  setTagReportProject(id: number): void {
    this.tagReportProject.set(id);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "tagReportProject", id),
    );
  }

  /** Persists which tag-report groups are folded shut. */
  setTagReportCollapsed(ids: number[]): void {
    this.tagReportCollapsed.set(ids);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "tagReportCollapsed", ids),
    );
  }

  /** Persists the decimal-hours display choice. */
  setTagReportDecimal(on: boolean): void {
    this.tagReportDecimal.set(on);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "tagReportDecimal", on),
    );
  }

  /** Validates and persists both core times; false (and unchanged) when invalid. */
  setCoreTimes(start: string, end: string): boolean {
    const window = parseCoreTimes(start, end);
    if (window === undefined) return false;
    this.coreStart.set(window.start);
    this.coreEnd.set(window.end);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "coreStart", window.start),
    );
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "coreEnd", window.end),
    );
    return true;
  }

  setWeekendVisible(visible: boolean): void {
    this.weekendVisible.set(visible);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "weekendVisible", visible),
    );
  }

  setJiraMode(enabled: boolean): void {
    this.jiraMode.set(enabled);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "jiraMode", enabled),
    );
  }

  /** Persists the trimmed base URL; empty input is ignored (the default stays). */
  setJiraBase(base: string): void {
    const v = base.trim();
    if (v === "") return;
    this.jiraBase.set(v);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "jiraBase", v),
    );
  }

  setRoundingEnabled(enabled: boolean): void {
    this.roundingEnabled.set(enabled);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "roundingEnabled", enabled),
    );
    // Enabling must leave a complete, billable row behind: the increment and
    // mode defaults are never written otherwise, and RoundingService decodes
    // the increment strictly (unset = misconfigured = null rate). An
    // enabled-but-incomplete row would silently disable every billed
    // computation — including the manual "recompute all" sweep — while the
    // UI shows the default rate as active.
    if (enabled) {
      safeRun("Failed to save settings", () =>
        writeSetting(
          this.settings,
          "roundingIncrement",
          this.roundingIncrement(),
        ),
      );
      safeRun("Failed to save settings", () =>
        writeSetting(this.settings, "roundingMode", this.roundingMode()),
      );
    }
  }

  /** Persists the increment; non-positive or non-integer values are ignored. */
  setRoundingIncrement(increment: number): void {
    if (!isBillableIncrement(increment)) return;
    this.roundingIncrement.set(increment);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "roundingIncrement", increment),
    );
  }

  setRoundingMode(mode: RoundingMode): void {
    this.roundingMode.set(mode);
    safeRun("Failed to save settings", () =>
      writeSetting(this.settings, "roundingMode", mode),
    );
  }

  private async load(): Promise<void> {
    // Only keys with a decodable stored value are applied, so a value the user
    // changed while the read was in flight is never clobbered by the default.
    const stored = await readStoredSettings(this.settings);
    if (stored.theme !== undefined) this.theme.set(stored.theme);
    if (stored.accent !== undefined) this.accent.set(stored.accent);
    if (stored.timelineVariant !== undefined)
      this.timelineVariant.set(stored.timelineVariant);
    if (stored.coreStart !== undefined) this.coreStart.set(stored.coreStart);
    if (stored.coreEnd !== undefined) this.coreEnd.set(stored.coreEnd);
    if (stored.weekendVisible !== undefined)
      this.weekendVisible.set(stored.weekendVisible);
    if (stored.jiraMode !== undefined) this.jiraMode.set(stored.jiraMode);
    if (stored.jiraBase !== undefined) this.jiraBase.set(stored.jiraBase);
    if (stored.roundingEnabled !== undefined)
      this.roundingEnabled.set(stored.roundingEnabled);
    if (stored.roundingIncrement !== undefined)
      this.roundingIncrement.set(stored.roundingIncrement);
    if (stored.roundingMode !== undefined)
      this.roundingMode.set(stored.roundingMode);
    if (stored.tagReportTags !== undefined)
      this.tagReportTags.set(stored.tagReportTags);
    if (stored.tagReportProject !== undefined)
      this.tagReportProject.set(stored.tagReportProject);
    if (stored.tagReportCollapsed !== undefined)
      this.tagReportCollapsed.set(stored.tagReportCollapsed);
    if (stored.tagReportDecimal !== undefined)
      this.tagReportDecimal.set(stored.tagReportDecimal);
    // Self-heal an incomplete rate row: an install that enabled rounding
    // before the increment was persisted (or a corrupt increment) can hold
    // `roundingEnabled` without a billable increment. The strict rate read
    // would treat the missing row as misconfigured and silently disable
    // every billed computation; write the effective value the UI shows.
    if (this.roundingEnabled() && stored.roundingIncrement === undefined) {
      safeRun("Failed to save settings", () =>
        writeSetting(
          this.settings,
          "roundingIncrement",
          this.roundingIncrement(),
        ),
      );
    }
    this.applyTheme();
    this.applyAccent();
  }

  private applyTheme(): void {
    const t = this.theme();
    const dark = t === "dark" || (t === "system" && this.media.matches);
    document.documentElement.classList.toggle("dark", dark);
  }

  /** `ember` matches the base palette, so the attribute is a no-op for it. */
  private applyAccent(): void {
    document.documentElement.dataset["accent"] = this.accent();
  }
}
