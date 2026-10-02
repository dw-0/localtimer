import { Injectable, inject, signal } from "@angular/core";
import { SettingsService } from "../data/settings.service";

export type Theme = "system" | "light" | "dark";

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

  private async load(): Promise<void> {
    const [rounding, theme] = await Promise.all([
      this.settings.get("rounding"),
      this.settings.get("theme"),
    ]);
    if (rounding !== null) this.rounding.set(parseRounding(rounding));
    if (theme !== null) this.theme.set(theme as Theme);
    this.applyTheme();
  }

  private applyTheme(): void {
    const t = this.theme();
    const dark = t === "dark" || (t === "system" && this.media.matches);
    document.documentElement.classList.toggle("dark", dark);
  }
}

function parseRounding(value: string): number {
  if (value === "off") return 0;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : 0;
}
