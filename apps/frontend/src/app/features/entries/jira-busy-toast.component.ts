import { Component, computed, inject } from "@angular/core";
import { JiraSyncService } from "./jira-sync.service";

/**
 * The global Jira busy toast (busy-indicator option B): a fixed card at the
 * bottom right, visible while any Jira API run is in flight. Shows the
 * live unit progress ("1 of 3"), the in-flight issue key, and a thin
 * progress bar. Purely presentational — all state comes from
 * {@link JiraSyncService.jiraBusy}, so every Jira flow (single send, group
 * send, day log, re-log, orphan delete) is covered automatically.
 */
@Component({
  selector: "app-jira-busy-toast",
  template: `
    @if (running()) {
      <div
        class="fixed right-4 bottom-4 z-50 w-72 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg"
        role="status"
        aria-live="polite">
        <div class="flex items-center gap-2.5 px-3 py-2.5">
          <span
            class="size-3.5 shrink-0 animate-spin rounded-full border-2 border-primary border-t-transparent"
            aria-hidden="true"></span>
          <div class="min-w-0 flex-1">
            <div class="flex items-baseline justify-between gap-2">
              <span class="text-xs font-medium">Jira</span>
              <span class="text-xs text-muted-foreground tabular-nums">
                {{ done() }} of {{ total() }}
              </span>
            </div>
            <div class="truncate text-xs text-muted-foreground">
              {{ sub() }}
            </div>
          </div>
        </div>
        <div class="h-0.5 bg-muted">
          <div
            class="h-full bg-primary transition-all duration-500"
            [style.width.%]="progress()"></div>
        </div>
      </div>
    }
  `,
})
export class JiraBusyToast {
  private readonly jiraSync = inject(JiraSyncService);

  readonly running = computed(() => this.jiraSync.jiraBusy().running);
  readonly total = computed(() => this.jiraSync.jiraBusy().total);
  readonly done = computed(() => this.jiraSync.jiraBusy().done);
  readonly sub = computed(() => {
    const { issueKey, action } = this.jiraSync.jiraBusy();
    if (!issueKey || !action) return "Syncing with Jira…";
    switch (action) {
      case "create":
        return `Adding worklog to ${issueKey}…`;
      case "update":
        return `Updating worklog on ${issueKey}…`;
      case "delete":
        return `Removing worklog from ${issueKey}…`;
    }
  });
  readonly progress = computed(() => {
    const b = this.jiraSync.jiraBusy();
    return b.total > 0 ? Math.round((b.done / b.total) * 100) : 0;
  });
}
