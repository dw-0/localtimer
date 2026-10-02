import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucidePencil, lucideTrash2, lucideX } from '@ng-icons/lucide';
import { Component, inject, input, signal } from '@angular/core';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmLabel } from '@spartan-ng/helm/label';
import { HlmItem, HlmItemActions, HlmItemContent } from '@spartan-ng/helm/item';
import { HlmComboboxImports } from '@spartan-ng/helm/combobox';
import {
	HlmDialog,
	HlmDialogContent,
	HlmDialogFooter,
	HlmDialogHeader,
	HlmDialogTitle,
	HlmDialogPortal,
	HlmDialogTrigger,
} from '@spartan-ng/helm/dialog';
import { TimeStore, type TimeEntry } from './store';
import { TagChip } from './tag-chip';
import { fmtClock, fmtHms, toLocalInput } from './time';

@Component({
	selector: 'app-entry-row',
	providers: [provideIcons({ lucidePencil, lucideTrash2, lucideX })],
	imports: [
		NgIcon,
		HlmButton,
		HlmInput,
		HlmLabel,
		HlmItem,
		HlmItemActions,
		HlmItemContent,
		HlmComboboxImports,
		HlmDialog,
		HlmDialogContent,
		HlmDialogFooter,
		HlmDialogHeader,
		HlmDialogTitle,
		HlmDialogPortal,
		HlmDialogTrigger,
		TagChip,
	],
	template: `
		<div class="px-4 py-0.5">
			<div hlmItem size="sm" class="rounded-md">
				<hlm-item-content class="flex min-w-0 flex-1 flex-row flex-wrap items-center justify-start gap-x-3 gap-y-1">
					<span class="w-24 shrink-0 text-xs tabular-nums text-muted-foreground">
						{{ fmtClock(entry().startedAt) }} – {{ fmtClock(entry().startedAt + entry().durationMs) }}
					</span>
					<span class="w-16 shrink-0 text-xs tabular-nums">{{ fmtHms(entry().durationMs) }}</span>
					@if (!entry().description) {
						<span class="text-xs italic text-muted-foreground">(no description)</span>
					}
					@for (id of entry().tagIds; track id) {
						<app-tag-chip [tag]="tagById(id)" />
					}
				</hlm-item-content>
				<hlm-item-actions class="shrink-0 gap-1">
					<hlm-dialog>
						<button
							hlmBtn
							variant="ghost"
							size="icon-sm"
							class="text-muted-foreground hover:text-foreground"
							(click)="openEdit()"
							hlmDialogTrigger
						>
							<ng-icon name="lucidePencil" />
						</button>
						<hlm-dialog-content class="max-w-md" *hlmDialogPortal>
							<hlm-dialog-header>
								<h5 hlmDialogTitle class="text-base font-medium">Edit entry</h5>
							</hlm-dialog-header>
							<div class="grid gap-4 py-2">
								<label hlmLabel
									>Description
									<input
										hlmInput
										class="mt-1.5"
										[value]="desc()"
										(input)="desc.set($any($event.target).value)"
									/>
								</label>
								<label hlmLabel
									>Started
									<input
										hlmInput
										class="mt-1.5"
										type="datetime-local"
										[value]="startIso()"
										(input)="startIso.set($any($event.target).value)"
									/>
								</label>
								<label hlmLabel
									>Duration (seconds)
									<input
										hlmInput
										class="mt-1.5"
										type="number"
										min="0"
										[value]="durSecs()"
										(input)="durSecs.set($any($event.target).valueAsNumber)"
									/>
								</label>
								<div>
									<label hlmLabel>Tags</label>
									<hlm-combobox-multiple class="mt-1.5 w-full" [value]="editTags()" (valueChange)="setEditTags($event)">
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
								</div>
							</div>
							<hlm-dialog-footer class="justify-end gap-2">
								<button hlmBtn variant="outline" hlmDialogClose>Cancel</button>
								<button hlmBtn (click)="save()">Save</button>
							</hlm-dialog-footer>
						</hlm-dialog-content>
					</hlm-dialog>
					<button
						hlmBtn
						variant="ghost"
						size="icon-sm"
						class="text-muted-foreground hover:text-destructive"
						(click)="delete()"
					>
						<ng-icon name="lucideTrash2" />
					</button>
				</hlm-item-actions>
			</div>
		</div>
	`,
})
export class EntryRow {
	readonly store = inject(TimeStore);
	readonly entry = input.required<TimeEntry>();
	readonly fmtClock = fmtClock;
	readonly fmtHms = fmtHms;

	readonly desc = signal('');
	readonly startIso = signal('');
	readonly durSecs = signal(0);
	readonly editTags = signal<string[]>([]);

	setEditTags(v: unknown): void {
		this.editTags.set((Array.isArray(v) ? v : []).map(String));
	}

	openEdit(): void {
		const e = this.entry();
		this.desc.set(e.description);
		this.startIso.set(toLocalInput(e.startedAt));
		this.durSecs.set(Math.round(e.durationMs / 1000));
		this.editTags.set([...e.tagIds]);
	}

	save(): void {
		const startedAt = this.startIso() ? new Date(this.startIso()).getTime() : this.entry().startedAt;
		this.store.saveEntry(this.entry().id, {
			description: this.desc().trim(),
			startedAt: Number.isFinite(startedAt) ? startedAt : this.entry().startedAt,
			durationMs: Math.max(0, (this.durSecs() || 0) * 1000),
			tagIds: this.editTags(),
		});
	}

	delete(): void {
		if (confirm('Delete this entry?')) this.store.deleteEntry(this.entry().id);
	}

	tagById(id: string) {
		return this.store.tags().find((t) => t.id === id)!;
	}
}
