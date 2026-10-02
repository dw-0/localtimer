import { TestBed } from '@angular/core/testing';
import { App } from './app';
import { appConfig } from './app.config';

describe('App (smoke)', () => {
	beforeEach(async () => {
		await TestBed.configureTestingModule({ imports: [App], providers: appConfig.providers }).compileComponents();
	});

	it('renders the agreed layout: header, entry list, day + group rows', () => {
		const fixture = TestBed.createComponent(App);
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		const text = el.textContent ?? '';
		const input = el.querySelector('input') as HTMLInputElement;
		expect(input.getAttribute('placeholder')).toContain('What are you working on?');
		expect(text).toContain('Start');
		expect(text).toContain('Entries');
		expect(text).toContain('Today');
		expect(text).toContain('Review PR');
		expect(text).toContain('Tags');
		const rows = el.querySelectorAll('app-entry-row').length;
		expect(rows).toBeGreaterThan(0);
	});
});
