import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucidePlay, lucidePlus, lucideSquare } from '@ng-icons/lucide';
import { Component, inject, signal } from '@angular/core';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmComboboxImports } from '@spartan-ng/helm/combobox';
import { TimeStore } from './store';
import { fmtHms } from './time';

@Component({
	selector: 'app-timer-header',
	providers: [provideIcons({ lucidePlay, lucideSquare, lucidePlus })],
	imports: [NgIcon, HlmButton, HlmInput, HlmComboboxImports],
	template: `
		<div class="flex items-center gap-4 px-4 py-3">
			@if (running()) {
				<div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
					<div class="text-3xl font-semibold tabular-nums tracking-tight">
						{{ fmtHms(elapsed()) }}
					</div>
					<div class="hidden h-8 w-px shrink-0 bg-border sm:block"></div>
					<div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
						<span class="truncate text-sm">{{
							running()!.description || '(no description)'
						}}</span>
						<hlm-combobox-multiple
							class="w-64"
							[value]="running()!.tagIds"
							(valueChange)="setTags($event)"
						>
							<hlm-combobox-chips>
								<ng-template hlmComboboxValues let-values>
									@for (v of values; track v) {
										<hlm-combobox-chip [value]="v">{{ store.tagLabel(v) }}</hlm-combobox-chip>
									}
								</ng-template>
								<input hlmComboboxChipInput placeholder="Add tag…" />
							</hlm-combobox-chips>
							<hlm-combobox-content *hlmComboboxPortal>
								<hlm-combobox-empty>No tags yet.</hlm-combobox-empty>
								<div hlmComboboxList>
									@for (t of store.tags(); track t.id) {
										<hlm-combobox-item [value]="t.id">{{ t.label }}</hlm-combobox-item>
									}
								</div>
							</hlm-combobox-content>
						</hlm-combobox-multiple>
						<div class="flex items-center gap-1">
							<input
								hlmInput
								class="h-8 w-32"
								placeholder="New tag"
								[value]="newTag()"
								(input)="newTag.set($any($event.target).value)"
								(keydown.enter)="addNewTag()"
							/>
							<button
								hlmBtn
								variant="outline"
								size="icon-sm"
								[disabled]="!newTag().trim()"
								(click)="addNewTag()"
							>
								<ng-icon name="lucidePlus" />
							</button>
						</div>
					</div>
				</div>
			} @else {
				<input
					hlmInput
					class="h-11 min-w-0 flex-1 text-base"
					placeholder="What are you working on?  (Enter to start)"
					[value]="desc()"
					(input)="desc.set($any($event.target).value)"
					(keydown.enter)="start()"
				/>
			}
			<button
				hlmBtn
				size="lg"
				[variant]="running() ? 'destructive' : 'default'"
				class="shrink-0"
				(click)="running() ? stop() : start()"
			>
				<ng-icon [name]="running() ? 'lucideSquare' : 'lucidePlay'" />
				{{ running() ? 'Stop' : 'Start' }}
			</button>
		</div>
	`,
})
export class TimerHeader {
	readonly store = inject(TimeStore);
	readonly fmtHms = fmtHms;
	readonly running = this.store.running;
	readonly elapsed = this.store.elapsed;
	readonly desc = signal('');
	readonly newTag = signal('');

	start(): void {
		this.store.start(this.desc().trim());
		this.desc.set('');
	}

	stop(): void {
		this.store.stop();
	}

	setTags(v: unknown): void {
		const ids = (Array.isArray(v) ? v : []).map(String);
		this.store.setRunningTags(ids);
	}

	addNewTag(): void {
		const tag = this.store.createTag(this.newTag());
		if (!tag || !this.store.running()) return;
		const ids = this.store.running()!.tagIds;
		if (!ids.includes(tag.id)) this.store.setRunningTags([...ids, tag.id]);
		this.newTag.set('');
	}
}
