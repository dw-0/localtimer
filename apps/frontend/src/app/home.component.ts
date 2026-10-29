import { Component, signal } from "@angular/core";
import { HlmToasterImports } from "@spartan-ng/helm/sonner";
import { EntryList } from "./features/entries/entry-list.component";
import { TimerHeader } from "./features/timer/timer-header.component";
import { TimelineOverview } from "./features/timeline/timeline-overview.component";

@Component({
  selector: "app-home",
  imports: [TimerHeader, EntryList, TimelineOverview, HlmToasterImports],
  template: `
    <div class="flex h-screen flex-col text-foreground">
      <header class="shrink-0 border-b">
        <app-timer-header
          (toggleOverview)="
            view.set(view() === 'ledger' ? 'overview' : 'ledger')" />
      </header>
      <main class="min-h-0 flex-1">
        @if (view() === "ledger") {
          <app-entry-list />
        } @else {
          <app-timeline-overview />
        }
      </main>
      <hlm-toaster />
    </div>
  `,
})
export class HomeView {
  // ponytail: throwaway showcase — in-place view swap, no router.
  readonly view = signal<"ledger" | "overview">("ledger");
}
