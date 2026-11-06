import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from "@angular/core";
import { provideBrnCalendarI18n } from "@spartan-ng/brain/calendar";
import { Timer } from "./features/timer/timer";
import { safeRun } from "./shared/errors";

export const appConfig: ApplicationConfig = {
  providers: [
    // Signal-driven app; avoid the whole-app detection pass per IPC/observer callback.
    provideZonelessChangeDetection(),
    provideBrowserGlobalErrorListeners(),
    // Brain's default calendar i18n resolves month names via the browser
    // locale; pin them to English to match the rest of the app.
    provideBrnCalendarI18n({
      // Year dropdown: past years plus the current one, never the future
      // (entries only start in the past).
      years: (startYear) => {
        const currentYear = new Date().getFullYear();
        const firstYear = startYear ?? currentYear - 100;
        return Array.from(
          { length: currentYear - firstYear + 1 },
          (_, i) => firstYear + i,
        );
      },
      formatHeader: (month, year) =>
        new Date(year, month).toLocaleDateString("en-US", {
          month: "long",
          year: "numeric",
        }),
      formatMonth: (month) =>
        new Date(2000, month).toLocaleDateString("en-US", { month: "short" }),
    }),
    // Restores a running entry that a window close or app restart interrupted.
    // A no-op in the plain-browser dev fallback (the stub executor has no row).
    provideAppInitializer(() => {
      safeRun("Failed to restore the running session", () =>
        inject(Timer).restore(),
      );
    }),
  ],
};
