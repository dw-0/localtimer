import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
} from "@angular/core";
import { provideIcons } from "@ng-icons/core";
import {
  lucidePlay,
  lucidePlus,
  lucideSquare,
  lucideX,
} from "@ng-icons/lucide";
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideIcons({ lucidePlay, lucideSquare, lucidePlus, lucideX }),
  ],
};
