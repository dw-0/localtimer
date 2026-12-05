import { Component, inject } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideCheck } from "@ng-icons/lucide";
import { HlmLabel } from "@spartan-ng/helm/label";
import {
  ACCENT_OPTIONS,
  AppSettings,
  type Accent,
  type Theme,
} from "./app-settings";

export const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** The settings dialog's Appearance pane: theme and accent. */
@Component({
  selector: "app-appearance-pane",
  host: { class: "flex min-w-0 flex-col gap-4" },
  imports: [NgIcon, HlmLabel],
  providers: [provideIcons({ lucideCheck })],
  templateUrl: "./appearance-pane.component.html",
})
export class AppearancePane {
  readonly s = inject(AppSettings);
  readonly themeOptions = THEME_OPTIONS;
  readonly accentOptions = ACCENT_OPTIONS;

  onTheme(v: Theme): void {
    this.s.setTheme(v);
  }

  onAccent(a: Accent): void {
    this.s.setAccent(a);
  }
}
