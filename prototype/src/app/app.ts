// PROTOTYPE — throwaway v0.1 layout clickdummy (ticket: prototype-v01-ui).
// Agreed layout as a single view set; no variant switching — the layout is
// already decided by `decide-domain-model`, this answers "does it feel right?".
import { Component, inject } from '@angular/core';
import { TimeStore } from './store';
import { TimerHeader } from './timer-header';
import { EntryList } from './entry-list';
import { TagsView } from './tags-view';

@Component({
	selector: 'app-root',
	imports: [TimerHeader, EntryList, TagsView],
	template: `
		<div class="flex h-screen flex-col bg-background text-foreground">
			<header class="shrink-0 border-b">
				<app-timer-header />
			</header>
			<main class="min-h-0 flex-1">
				@if (store.view() === 'entries') {
					<app-entry-list />
				} @else {
					<app-tags-view />
				}
			</main>
		</div>
	`,
})
export class App {
	readonly store = inject(TimeStore);
}
