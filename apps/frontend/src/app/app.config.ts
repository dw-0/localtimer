import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from "@angular/core";
import { provideBrnCalendarI18n } from "@spartan-ng/brain/calendar";
import { Timer } from "./features/timer/timer";

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Brain's default calendar i18n resolves month names via the browser
    // locale; pin them to English to match the rest of the app.
    provideBrnCalendarI18n({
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
      void inject(Timer).restore();
    }),
  ],
};
