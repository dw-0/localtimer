import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideIcons } from '@ng-icons/core';
import { provideRouter } from '@angular/router';
import {
	lucideArrowLeft,
	lucideChevronDown,
	lucidePencil,
	lucidePlay,
	lucidePlus,
	lucideSquare,
	lucideTags,
	lucideTrash2,
} from '@ng-icons/lucide';
import { routes } from './app.routes';
import { TimeStore } from './store';

export const appConfig: ApplicationConfig = {
	providers: [
		provideBrowserGlobalErrorListeners(),
		provideRouter(routes),
		{ provide: TimeStore, useClass: TimeStore },
		provideIcons({
			lucideArrowLeft,
			lucideChevronDown,
			lucidePencil,
			lucidePlay,
			lucidePlus,
			lucideSquare,
			lucideTags,
			lucideTrash2,
		}),
	],
};
