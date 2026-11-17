import { Component, signal } from "@angular/core";
import { HlmToasterImports } from "@spartan-ng/helm/sonner";
import { JiraBusyToast } from "./features/entries/jira-busy-toast.component";
import { EntryList } from "./features/entries/entry-list.component";
import { TimelineOverview } from "./features/timeline/timeline-overview.component";
import {
  TimerHeader,
  type AppView,
} from "./features/timer/timer-header.component";

@Component({
  selector: "app-home",
  imports: [
    TimerHeader,
    EntryList,
    TimelineOverview,
    JiraBusyToast,
    HlmToasterImports,
  ],
  template: `
    <div class="flex h-screen flex-col text-foreground">
      <header class="shrink-0 border-b">
        <app-timer-header [view]="view()" (viewChange)="view.set($event)" />
      </header>
      <main class="min-h-0 flex-1">
        @if (view() === "ledger") {
          <app-entry-list />
        } @else {
          <app-timeline-overview />
        }
      </main>
      <hlm-toaster />
      <app-jira-busy-toast />
    </div>
  `,
})
export class HomeView {
  // ponytail: throwaway showcase — in-place view swap, no router.
  readonly view = signal<AppView>("ledger");
}
