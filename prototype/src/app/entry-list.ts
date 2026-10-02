import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideChevronDown, lucideTags } from '@ng-icons/lucide';
import { Component, inject, signal } from '@angular/core';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCollapsible, HlmCollapsibleContent, HlmCollapsibleTrigger } from '@spartan-ng/helm/collapsible';
import { HlmEmpty, HlmEmptyContent, HlmEmptyDescription, HlmEmptyTitle } from '@spartan-ng/helm/empty';
import { TimeStore } from './store';
import { EntryRow } from './entry-row';
import { TagChip } from './tag-chip';
import { fmtHms } from './time';

@Component({
	selector: 'app-entry-list',
	providers: [provideIcons({ lucideChevronDown, lucideTags })],
	imports: [
		NgIcon,
		HlmButton,
		HlmCollapsible,
		HlmCollapsibleContent,
		HlmCollapsibleTrigger,
		HlmEmpty,
		HlmEmptyContent,
		HlmEmptyDescription,
		HlmEmptyTitle,
		EntryRow,
		TagChip,
	],
	template: `
		<div class="flex h-full min-h-0 flex-col">
			<div class="flex shrink-0 items-center justify-between border-b px-4 py-2">
				<h2 class="text-sm font-medium">Entries</h2>
				<button hlmBtn variant="ghost" size="sm" (click)="store.view.set('tags')">
					<ng-icon name="lucideTags" />
					Tags
				</button>
			</div>
			<div class="min-h-0 flex-1 overflow-y-auto">
				@if (store.days().length === 0) {
					<div class="p-8">
						<div hlmEmpty class="max-w-sm border-0 px-0 py-16">
							<hlm-empty-content class="gap-1">
								<div hlmEmptyTitle class="text-base font-medium">No entries yet</div>
								<div hlmEmptyDescription class="text-sm text-muted-foreground">Start the timer above to record your first entry.</div>
							</hlm-empty-content>
						</div>
					</div>
				}
				@for (day of store.days(); track day.key) {
					<section hlmCollapsible [expanded]="isOpen('d' + day.key)" (expandedChange)="setOpen('d' + day.key, $event)" class="border-b">
						<button
							hlmCollapsibleTrigger
							class="group flex w-full items-center gap-2 px-4 py-2.5 text-left transition-colors hover:bg-muted/50"
						>
							<ng-icon name="lucideChevronDown" class="text-muted-foreground group-data-[state=open]:rotate-180" />
							<span class="text-sm font-medium">{{ day.label }}</span>
							<span class="ml-auto text-xs tabular-nums text-muted-foreground">{{ fmtHms(day.totalMs) }}</span>
						</button>
						<div hlmCollapsibleContent class="pb-2">
							@for (g of day.groups; track g.key) {
								<div hlmCollapsible [expanded]="isOpen('g' + g.key)" (expandedChange)="setOpen('g' + g.key, $event)" class="px-4 pb-2">
									<button
										hlmCollapsibleTrigger
										class="group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50"
									>
										<ng-icon name="lucideChevronDown" class="text-muted-foreground group-data-[state=open]:rotate-180" />
										<span class="truncate text-sm">{{ g.description || '(no description)' }}</span>
										<span class="flex min-w-0 flex-wrap items-center gap-1">
											@for (id of g.tagIds; track id) {
												<app-tag-chip [tag]="tagById(id)" />
											}
										</span>
										<span class="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
											{{ g.entries.length }} × · {{ fmtHms(g.totalMs) }}
										</span>
									</button>
									<div hlmCollapsibleContent class="mt-1">
										@for (en of g.entries; track en.id) {
											<app-entry-row [entry]="en" />
										}
									</div>
								</div>
							}
						</div>
					</section>
				}
			</div>
		</div>
	`,
})
export class EntryList {
	readonly store = inject(TimeStore);
	readonly fmtHms = fmtHms;
	private readonly openState = signal<Record<string, boolean>>({});

	isOpen(key: string): boolean {
		return this.openState()[key] ?? true;
	}

	setOpen(key: string, open: boolean): void {
		this.openState.update((m) => ({ ...m, [key]: open }));
	}

	tagById(id: string) {
		return this.store.tags().find((t) => t.id === id)!;
	}
}
