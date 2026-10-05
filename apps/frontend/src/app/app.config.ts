import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from "@angular/core";
import { Timer } from "./features/timer/timer";

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Restores a running entry that a window close or app restart interrupted.
    // A no-op in the plain-browser dev fallback (the stub executor has no row).
    provideAppInitializer(() => {
      void inject(Timer).restore();
    }),
  ],
};
