import { computed, inject, Injectable, signal } from "@angular/core";
import { RoundingMode } from "../../../data/rounding";
import { SettingsService } from "../../../data/settings.service";
import { safeRun } from "../../shared/errors";
import {
  timeToSec,
  type TimelineVariant,
  type TimeWindow,
} from "../timeline/timeline";

export type Theme = "system" | "light" | "dark";
export type Accent = "ember" | "moss" | "sky" | "slate";

export const ACCENT_OPTIONS: {
  value: Accent;
  label: string;
  swatch: string;
}[] = [
  { value: "ember", label: "Ember", swatch: "#f59e0b" },
  { value: "moss", label: "Moss", swatch: "#22c55e" },
  { value: "sky", label: "Sky", swatch: "#3b82f6" },
  { value: "slate", label: "Slate", swatch: "#a1a1aa" },
];

/** OS dark-mode query; `system` follows it, light/dark override it. */
const DARK_QUERY = "(prefers-color-scheme: dark)";

const isTheme = (v: unknown): v is Theme =>
  v === "dark" || v === "light" || v === "system";

export const CORE_TIME_DEFAULTS = { start: "08:00", end: "18:00" };

const isHhMm = (v: unknown): v is string =>
  typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/**
 * Reactive view over the `settings` table: loaded at startup, persisted
 * on change. Constructed at bootstrap (AppComponent), so the persisted
 * theme applies on every launch.
 */
@Injectable({ providedIn: "root" })
export class AppSettings {
  private readonly settings = inject(SettingsService);
  private readonly media = window.matchMedia(DARK_QUERY);

  readonly theme = signal<Theme>("system");
  readonly accent = signal<Accent>("ember");
  readonly timelineVariant = signal<TimelineVariant>("week");
  readonly coreStart = signal<string>(CORE_TIME_DEFAULTS.start);
  readonly coreEnd = signal<string>(CORE_TIME_DEFAULTS.end);
  readonly weekendVisible = signal(true);
  /** Jira mode: an optional ticket key shown before the description. */
  readonly jiraMode = signal(false);
  /** Jira instance root (https://...); the backend appends /rest/api/2.
   *  Deliberately empty by default: the input is not prefilled with a company
   *  instance, it shows a generic placeholder until the user types their own. */
  readonly jiraBase = signal<string>("");
  /** Time rounding (ticket 03): round tracked time to a billable increment. */
  readonly roundingEnabled = signal(false);
  /** The billable increment in minutes (integer > 0). */
  readonly roundingIncrement = signal(15);
  /** How the increment is applied: up / down / nearest. */
  readonly roundingMode = signal<RoundingMode>("nearest");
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
    safeRun("Failed to save settings", () => this.settings.set("theme", theme));
  }

  setAccent(accent: Accent): void {
    this.accent.set(accent);
    this.applyAccent();
    safeRun("Failed to save settings", () =>
      this.settings.set("accent", accent),
    );
  }

  setTimelineVariant(variant: TimelineVariant): void {
    this.timelineVariant.set(variant);
    safeRun("Failed to save settings", () =>
      this.settings.set("timelineVariant", variant),
    );
  }

  /** Validates and persists both core times; false (and unchanged) when invalid. */
  setCoreTimes(start: string, end: string): boolean {
    if (!isHhMm(start) || !isHhMm(end) || start >= end) return false;
    this.coreStart.set(start);
    this.coreEnd.set(end);
    safeRun("Failed to save settings", () =>
      this.settings.set("coreStart", start),
    );
    safeRun("Failed to save settings", () => this.settings.set("coreEnd", end));
    return true;
  }

  setWeekendVisible(visible: boolean): void {
    this.weekendVisible.set(visible);
    safeRun("Failed to save settings", () =>
      this.settings.set("weekendVisible", visible ? "1" : "0"),
    );
  }

  setJiraMode(enabled: boolean): void {
    this.jiraMode.set(enabled);
    safeRun("Failed to save settings", () =>
      this.settings.set("jiraMode", enabled ? "1" : "0"),
    );
  }

  /** Persists the trimmed base URL; empty input is ignored (the default stays). */
  setJiraBase(base: string): void {
    const v = base.trim();
    if (v === "") return;
    this.jiraBase.set(v);
    safeRun("Failed to save settings", () => this.settings.set("jiraBase", v));
  }

  setRoundingEnabled(enabled: boolean): void {
    this.roundingEnabled.set(enabled);
    safeRun("Failed to save settings", () =>
      this.settings.set("roundingEnabled", enabled ? "1" : "0"),
    );
  }

  /** Persists the increment; non-positive or non-integer values are ignored. */
  setRoundingIncrement(increment: number): void {
    if (!Number.isInteger(increment) || increment <= 0) return;
    this.roundingIncrement.set(increment);
    safeRun("Failed to save settings", () =>
      this.settings.set("roundingIncrement", String(increment)),
    );
  }

  setRoundingMode(mode: RoundingMode): void {
    this.roundingMode.set(mode);
    safeRun("Failed to save settings", () =>
      this.settings.set("roundingMode", mode),
    );
  }

  private async load(): Promise<void> {
    const [
      theme,
      accent,
      timelineVariant,
      coreStart,
      coreEnd,
      weekendVisible,
      jiraMode,
      jiraBase,
      roundingEnabled,
      roundingIncrement,
      roundingMode,
    ] = await Promise.all([
      this.settings.get("theme"),
      this.settings.get("accent"),
      this.settings.get("timelineVariant"),
      this.settings.get("coreStart"),
      this.settings.get("coreEnd"),
      this.settings.get("weekendVisible"),
      this.settings.get("jiraMode"),
      this.settings.get("jiraBase"),
      this.settings.get("roundingEnabled"),
      this.settings.get("roundingIncrement"),
      this.settings.get("roundingMode"),
    ]);
    if (isTheme(theme)) this.theme.set(theme);
    if (accent !== null && ACCENT_OPTIONS.some((a) => a.value === accent)) {
      this.accent.set(accent as Accent);
    }
    if (
      timelineVariant === "day" ||
      timelineVariant === "week" ||
      timelineVariant === "month"
    ) {
      this.timelineVariant.set(timelineVariant);
    }
    if (isHhMm(coreStart) && isHhMm(coreEnd) && coreStart < coreEnd) {
      this.coreStart.set(coreStart);
      this.coreEnd.set(coreEnd);
    }
    if (weekendVisible === "0") this.weekendVisible.set(false);
    if (jiraMode === "1") this.jiraMode.set(true);
    if (typeof jiraBase === "string" && jiraBase.trim() !== "") {
      this.jiraBase.set(jiraBase);
    }
    if (roundingEnabled === "1") this.roundingEnabled.set(true);
    const inc = Number(roundingIncrement);
    if (Number.isInteger(inc) && inc > 0) this.roundingIncrement.set(inc);
    if (
      roundingMode === "up" ||
      roundingMode === "down" ||
      roundingMode === "nearest"
    ) {
      this.roundingMode.set(roundingMode);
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
