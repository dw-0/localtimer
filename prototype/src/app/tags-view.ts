import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideArrowLeft, lucidePlus, lucideTrash2 } from '@ng-icons/lucide';
import { Component, inject, signal } from '@angular/core';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmEmpty, HlmEmptyContent, HlmEmptyDescription, HlmEmptyTitle } from '@spartan-ng/helm/empty';
import { TimeStore } from './store';

@Component({
	selector: 'app-tags-view',
	providers: [provideIcons({ lucideArrowLeft, lucidePlus, lucideTrash2 })],
	imports: [NgIcon, HlmButton, HlmInput, HlmEmpty, HlmEmptyContent, HlmEmptyDescription, HlmEmptyTitle],
	template: `
		<div class="flex h-full min-h-0 flex-col">
			<div class="flex shrink-0 items-center justify-between border-b px-4 py-2">
				<h2 class="text-sm font-medium">Tags</h2>
				<button hlmBtn variant="ghost" size="sm" (click)="store.view.set('entries')">
					<ng-icon name="lucideArrowLeft" />
					Entries
				</button>
			</div>
			<div class="min-h-0 flex-1 overflow-y-auto p-4">
				<div class="mx-auto max-w-2xl">
					<div class="mb-4 flex gap-2">
						<input
							hlmInput
							class="h-9 flex-1"
							placeholder="Create a new tag"
							[value]="newLabel()"
							(input)="newLabel.set($any($event.target).value)"
							(keydown.enter)="create()"
						/>
						<button hlmBtn class="h-9" [disabled]="!newLabel().trim()" (click)="create()">
							<ng-icon name="lucidePlus" />
							Create
						</button>
					</div>
					@if (store.tags().length === 0) {
						<div hlmEmpty class="max-w-sm border-0 px-0 py-16">
							<hlm-empty-content class="gap-1">
								<div hlmEmptyTitle class="text-base font-medium">No tags yet</div>
								<div hlmEmptyDescription class="text-sm text-muted-foreground">Tags group your entries. Create one above.</div>
							</hlm-empty-content>
						</div>
					}
					@for (t of store.tags(); track t.id) {
						<div class="flex items-center gap-3 border-b py-2.5 last:border-0">
							<span class="size-3 shrink-0 rounded-full" [style.background]="t.color"></span>
							<input
								hlmInput
								class="h-8 min-w-0 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
								[value]="t.label"
								(input)="draft[t.id] = $any($event.target).value"
								(keydown.enter)="commit(t.id)"
								(blur)="commit(t.id)"
							/>
							<span class="w-20 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
								{{ store.tagCount(t.id) }} entries
							</span>
							<button
								hlmBtn
								variant="ghost"
								size="icon-sm"
								class="shrink-0 text-muted-foreground hover:text-destructive"
								(click)="remove(t.id)"
							>
								<ng-icon name="lucideTrash2" />
							</button>
						</div>
					}
				</div>
			</div>
		</div>
	`,
})
export class TagsView {
	readonly store = inject(TimeStore);
	readonly newLabel = signal('');
	draft: Record<string, string> = {};

	create(): void {
		const tag = this.store.createTag(this.newLabel());
		if (tag) this.newLabel.set('');
	}

	commit(id: string): void {
		const label = this.draft[id];
		if (label !== undefined) {
			this.store.renameTag(id, label);
			delete this.draft[id];
		}
	}

	remove(id: string): void {
		const t = this.store.tags().find((x) => x.id === id);
		if (t && confirm(`Delete tag "${t.label}"? Entries keep their other tags.`)) {
			this.store.deleteTag(id);
		}
	}
}
