import { Injectable, inject, signal } from "@angular/core";
import { SettingsService } from "../../../data/settings.service";
import type { TimelineVariant } from "../timeline/timeline";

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

  constructor() {
    this.media.addEventListener("change", () => this.applyTheme());
    void this.load();
  }

  setTheme(theme: Theme): void {
    this.theme.set(theme);
    this.applyTheme();
    void this.settings.set("theme", theme);
  }

  setAccent(accent: Accent): void {
    this.accent.set(accent);
    this.applyAccent();
    void this.settings.set("accent", accent);
  }

  setTimelineVariant(variant: TimelineVariant): void {
    this.timelineVariant.set(variant);
    void this.settings.set("timelineVariant", variant);
  }

  private async load(): Promise<void> {
    const [theme, accent, timelineVariant] = await Promise.all([
      this.settings.get("theme"),
      this.settings.get("accent"),
      this.settings.get("timelineVariant"),
    ]);
    if (isTheme(theme)) this.theme.set(theme);
    if (accent !== null && ACCENT_OPTIONS.some((a) => a.value === accent)) {
      this.accent.set(accent as Accent);
    }
    if (timelineVariant === "day" || timelineVariant === "week" || timelineVariant === "month") {
      this.timelineVariant.set(timelineVariant);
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
