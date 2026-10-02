import { Component } from "@angular/core";
import { EntryList } from "./entry-list.component";
import { TimerHeader } from "./timer-header.component";

@Component({
  selector: "app-root",
  imports: [TimerHeader, EntryList],
  template: `
    <div class="flex h-screen flex-col bg-background text-foreground">
      <header class="shrink-0 border-b">
        <app-timer-header />
      </header>
      <main class="min-h-0 flex-1">
        <app-entry-list />
      </main>
    </div>
  `,
})
export class AppComponent {}
