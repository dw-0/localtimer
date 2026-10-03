import { Component } from "@angular/core";
import { EntryList } from "./entry-list.component";
import { TimerHeader } from "./timer-header.component";

@Component({
  selector: "app-home",
  imports: [TimerHeader, EntryList],
  template: `
    <div class="flex h-screen flex-col bg-background text-foreground">
      <header class="shrink-0 border-b">
        <app-timer-header />
      </header>
      <main class="min-h-0 flex-1">
        <div class="mx-auto h-full w-full max-w-3xl">
          <app-entry-list />
        </div>
      </main>
    </div>
  `,
})
export class HomeView {}
