import { Injectable, inject, signal } from "@angular/core";
import { SettingsService } from "../../../data/settings.service";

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

/**
 * Reactive view over the `settings` table: loaded at startup, persisted
 * on change. Constructed on first inject (entry list renders at
 * bootstrap), so the persisted theme applies on every launch.
 */
@Injectable({ providedIn: "root" })
export class AppSettings {
  private readonly settings = inject(SettingsService);
  private readonly media = window.matchMedia(DARK_QUERY);

  /** Display rounding step in seconds: 0 (off) | 900 | 3600. */
  readonly rounding = signal(0);
  readonly theme = signal<Theme>("system");
  readonly accent = signal<Accent>("ember");

  constructor() {
    this.media.addEventListener("change", () => this.applyTheme());
    void this.load();
  }

  setRounding(step: number): void {
    this.rounding.set(step);
    void this.settings.set("rounding", step === 0 ? "off" : String(step));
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

  private async load(): Promise<void> {
    const [rounding, theme, accent] = await Promise.all([
      this.settings.get("rounding"),
      this.settings.get("theme"),
      this.settings.get("accent"),
    ]);
    if (rounding !== null) this.rounding.set(parseRounding(rounding));
    if (theme !== null) this.theme.set(theme as Theme);
    if (accent !== null && ACCENT_OPTIONS.some((a) => a.value === accent)) {
      this.accent.set(accent as Accent);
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

function parseRounding(value: string): number {
  if (value === "off") return 0;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : 0;
}
