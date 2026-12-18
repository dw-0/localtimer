import { Component, computed, inject } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucidePlugZap, lucideScrollText, lucideUnplug } from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmCheckbox } from "@spartan-ng/helm/checkbox";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { HlmLabel } from "@spartan-ng/helm/label";
import { HlmSeparator } from "@spartan-ng/helm/separator";
import { Timer } from "../timer/timer";
import { AppSettings } from "./app-settings";
import { JiraConnection } from "./jira-connection";
import { JiraProtocolDialog } from "./jira-protocol-dialog.component";
import { JiraRulesSection } from "./jira-rules-section.component";

/**
 * The settings dialog's Jira pane: the Jira Mode gate, the instance base and
 * the connection form. The connection state lives in {@link JiraConnection},
 * provided by the dialog so the keychain check runs at most once per open —
 * the pane itself is destroyed on every section switch.
 */
@Component({
  selector: "app-jira-pane",
  host: { class: "flex min-w-0 flex-col gap-4" },
  imports: [
    NgIcon,
    HlmButton,
    HlmCheckbox,
    HlmLabel,
    HlmSeparator,
    JiraRulesSection,
  ],
  providers: [
    provideIcons({ lucidePlugZap, lucideScrollText, lucideUnplug }),
  ],
  templateUrl: "./jira-pane.component.html",
})
export class JiraPane {
  readonly s = inject(AppSettings);
  readonly conn = inject(JiraConnection);
  private readonly timer = inject(Timer);
  private readonly dialog = inject(HlmDialogService);

  /**
   * The Jira toggle is locked while a session runs: the key of the running
   * entry stays editable in the timer until it is stopped, and switching
   * the mode mid-run would hide the field out from under it.
   */
  readonly locked = computed(() => this.timer.running() !== null);

  constructor() {
    this.conn.check();
  }

  onMode(enabled: boolean): void {
    if (this.locked()) return; // the checkbox is disabled anyway; the guard is the snap-back
    this.s.setJiraMode(enabled);
  }

  onBase(e: Event): void {
    this.s.setJiraBase((e.target as HTMLInputElement).value);
  }

  onPatInput(e: Event): void {
    this.conn.setPat((e.target as HTMLInputElement).value);
  }

  /** Opens the read-only Jira protocol log dialog (ticket 09). */
  openProtocolLog(): void {
    this.dialog.open(JiraProtocolDialog, {
      // `vw` (not `%`): the CDK panel is content-sized, so a `%` width
      // resolves circularly against it.
      contentClass: "sm:w-[86vw] sm:max-w-[86vw]",
    });
  }
}
