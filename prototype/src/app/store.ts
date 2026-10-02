// PROTOTYPE — throwaway in-memory store. No persistence: state lives in signals.
import { computed, signal } from '@angular/core';

export interface Tag {
	id: string;
	label: string;
	color: string;
}

export interface TimeEntry {
	id: string;
	description: string;
	startedAt: number; // epoch ms
	durationMs: number; // exact milliseconds
	tagIds: string[];
}

export interface RunningEntry {
	description: string;
	startedAt: number;
	tagIds: string[];
}

export interface EntryGroup {
	key: string;
	description: string;
	tagIds: string[];
	entries: TimeEntry[];
	totalMs: number;
}

export interface DayGroup {
	key: string;
	label: string;
	totalMs: number;
	groups: EntryGroup[];
}

const PALETTE = [
	'#3b82f6',
	'#8b5cf6',
	'#22c55e',
	'#f59e0b',
	'#0ea5e9',
	'#e11d48',
	'#14b8a6',
	'#a3e635',
];

let uid = 0;
const nextId = (p: string) => `${p}${++uid}`;

function at(dayOffset: number, hm: string, durMs: number) {
	const [h, m] = hm.split(':').map(Number);
	const d = new Date();
	d.setDate(d.getDate() - dayOffset);
	d.setHours(h, m, 0, 0);
	return { startedAt: d.getTime(), durationMs: durMs };
}

const MIN = 60_000;

function sampleData(): { tags: Tag[]; entries: TimeEntry[] } {
	const t = (label: string): Tag => ({ id: nextId('t'), label, color: PALETTE[uid % PALETTE.length] });
	const work = t('work');
	const acme = t('client-acme');
	const personal = t('personal');
	const meetings = t('meetings');
	const focus = t('deep-work');
	const tags = [work, acme, personal, meetings, focus];

	const e = (
		day: number,
		hm: string,
		dur: number,
		description: string,
		tagIds: string[],
	): TimeEntry => ({
		id: nextId('e'),
		description,
		startedAt: at(day, hm, 0).startedAt,
		durationMs: dur,
		tagIds,
	});

	const entries = [
		// today
		e(0, '09:05', 45 * MIN, 'Review PR', [work.id, focus.id]),
		e(0, '10:10', 30 * MIN, 'Review PR', [work.id, focus.id]),
		e(0, '11:00', 30 * MIN, 'Client call — Acme', [acme.id, meetings.id]),
		e(0, '13:00', 45 * MIN, 'Write release notes', [work.id]),
		e(0, '14:00', 35 * MIN, 'Review PR', [work.id, focus.id]),
		// yesterday
		e(1, '08:30', 20 * MIN, 'Plan the week', [work.id, meetings.id]),
		e(1, '09:00', 130 * MIN, 'Refactor onboarding', [work.id, focus.id]),
		e(1, '11:30', 25 * MIN, 'Review PR', [work.id, focus.id]),
		e(1, '16:00', 30 * MIN, '', [personal.id]),
		e(1, '18:30', 40 * MIN, 'Grocery run', [personal.id]),
		// two days ago
		e(2, '09:15', 55 * MIN, 'Client call — Acme', [acme.id, meetings.id]),
		e(2, '13:30', 90 * MIN, 'Refactor onboarding', [work.id, focus.id]),
	];
	return { tags, entries };
}

function dayKey(ts: number): string {
	const d = new Date(ts);
	return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function dayLabel(key: string): string {
	const today = dayKey(Date.now());
	const y = new Date();
	y.setDate(y.getDate() - 1);
	if (key === today) return 'Today';
	if (key === dayKey(y.getTime())) return 'Yesterday';
	const [yy, mm, dd] = key.split('-').map(Number);
	return new Date(yy, mm - 1, dd).toLocaleDateString(undefined, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
	});
}

function groupEntries(entries: TimeEntry[]): DayGroup[] {
	const byDay = new Map<string, TimeEntry[]>();
	for (const en of entries) {
		const k = dayKey(en.startedAt);
		byDay.set(k, [...(byDay.get(k) ?? []), en]);
	}
	return [...byDay.entries()]
		.map(([key, dayEntries]) => {
			const byGroup = new Map<string, TimeEntry[]>();
			for (const en of dayEntries) {
				const gk = `${en.description}|${[...en.tagIds].sort().join(',')}`;
				byGroup.set(gk, [...(byGroup.get(gk) ?? []), en]);
			}
			const groups = [...byGroup.entries()].map(([gk, ges]) => ({
				key: gk,
				description: ges[0].description,
				tagIds: ges[0].tagIds,
				entries: [...ges].sort((a, b) => b.startedAt - a.startedAt),
				totalMs: ges.reduce((sum, x) => sum + x.durationMs, 0),
			}));
			groups.sort((a, b) => b.entries[0].startedAt - a.entries[0].startedAt);
			return {
				key,
				label: dayLabel(key),
				groups,
				totalMs: dayEntries.reduce((sum, x) => sum + x.durationMs, 0),
			};
		})
		.sort((a, b) => {
			const la = a.groups[0]?.entries[0]?.startedAt ?? 0;
			const lb = b.groups[0]?.entries[0]?.startedAt ?? 0;
			return lb - la;
		});
}

export class TimeStore {
	private readonly seed = sampleData();

	readonly tags = signal<Tag[]>(this.seed.tags);
	readonly entries = signal<TimeEntry[]>(this.seed.entries);
	readonly running = signal<RunningEntry | null>(null);
	readonly view = signal<'entries' | 'tags'>('entries');
	readonly tick = signal(Date.now());

	readonly days = computed(() => groupEntries(this.entries()));
	readonly elapsed = computed(() => {
		const r = this.running();
		return r ? Math.max(0, this.tick() - r.startedAt) : 0;
	});

	constructor() {
		setInterval(() => {
			if (this.running()) this.tick.set(Date.now());
		}, 500);
	}

	// --- timer ---

	start(description: string): void {
		if (this.running()) return;
		this.running.set({ description, startedAt: Date.now(), tagIds: [] });
	}

	stop(): void {
		const r = this.running();
		if (!r) return;
		const now = Date.now();
		this.entries.update((es) => [
			...es,
			{
				id: nextId('e'),
				description: r.description,
				startedAt: r.startedAt,
				durationMs: now - r.startedAt,
				tagIds: [...r.tagIds],
			},
		]);
		this.running.set(null);
	}

	setRunningTags(tagIds: string[]): void {
		this.running.update((r) => (r ? { ...r, tagIds } : r));
	}

	// --- tags ---

	createTag(label: string): Tag | null {
		const trimmed = label.trim();
		if (!trimmed) return null;
		const existing = this.tags().find((t) => t.label.toLowerCase() === trimmed.toLowerCase());
		if (existing) return existing;
		const tag: Tag = {
			id: nextId('t'),
			label: trimmed,
			color: PALETTE[this.tags().length % PALETTE.length],
		};
		this.tags.update((ts) => [...ts, tag]);
		return tag;
	}

	renameTag(id: string, label: string): void {
		const trimmed = label.trim();
		if (!trimmed) return;
		this.tags.update((ts) => ts.map((t) => (t.id === id ? { ...t, label: trimmed } : t)));
	}

	deleteTag(id: string): void {
		this.tags.update((ts) => ts.filter((t) => t.id !== id));
		this.entries.update((es) => es.map((en) => ({ ...en, tagIds: en.tagIds.filter((x) => x !== id) })));
		this.running.update((r) => (r ? { ...r, tagIds: r.tagIds.filter((x) => x !== id) } : r));
	}

	tagCount(id: string): number {
		return this.entries().filter((en) => en.tagIds.includes(id)).length;
	}

	// --- entries ---

	saveEntry(id: string, patch: Partial<Omit<TimeEntry, 'id'>>): void {
		this.entries.update((es) => es.map((en) => (en.id === id ? { ...en, ...patch } : en)));
	}

	deleteEntry(id: string): void {
		this.entries.update((es) => es.filter((en) => en.id !== id));
	}

	tagLabel(id: string): string {
		return this.tags().find((t) => t.id === id)?.label ?? id;
	}
}
