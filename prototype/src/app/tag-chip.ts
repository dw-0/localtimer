import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideX } from '@ng-icons/lucide';
import { Component, input, output } from '@angular/core';
import type { Tag } from './store';

@Component({
	selector: 'app-tag-chip',
	providers: [provideIcons({ lucideX })],
	imports: [NgIcon],
	template: `
		<span
			class="inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs"
			[style.background]="tag().color + '14'"
			[style.borderColor]="tag().color + '40'"
			[style.color]="tag().color"
		>
			{{ tag().label }}
			@if (removable()) {
				<button
					type="button"
					class="cursor-pointer opacity-70 hover:opacity-100"
					(click)="removed.emit()"
				>
					<ng-icon name="lucideX" />
				</button>
			}
		</span>
	`,
})
export class TagChip {
	readonly tag = input.required<Tag>();
	readonly removable = input(false);
	readonly removed = output<void>();
}
