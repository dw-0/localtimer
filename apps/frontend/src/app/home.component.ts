import { Component } from "@angular/core";
import { EntryList } from "./features/entries/entry-list.component";
import { TimerHeader } from "./features/timer/timer-header.component";

@Component({
  selector: "app-home",
  imports: [TimerHeader, EntryList],
  template: `
    <div class="flex h-screen flex-col bg-background text-foreground">
      <header class="shrink-0 border-b">
        <app-timer-header />
      </header>
      <main class="min-h-0 flex-1">
        <div class="h-full w-full">
          <app-entry-list />
        </div>
      </main>
    </div>
  `,
})
export class HomeView {}
