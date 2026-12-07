import { Component, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideCalendar,
  lucideDatabase,
  lucideInfo,
  lucidePalette,
  lucideTicket,
} from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmSeparator } from "@spartan-ng/helm/separator";
import { AboutPane } from "./about-pane.component";
import { AppearancePane } from "./appearance-pane.component";
import { DataPane } from "./data-pane.component";
import { JiraConnection } from "./jira-connection";
import { JiraPane } from "./jira-pane.component";
import { TimelinePane } from "./timeline-pane.component";

export type PaneKey = "timeline" | "appearance" | "data" | "jira" | "about";

const SECTIONS: { key: PaneKey; label: string; icon: string }[] = [
  // Alphabetical; "About" stays pinned to the bottom.
  { key: "appearance", label: "Appearance", icon: "lucidePalette" },
  { key: "data", label: "Data", icon: "lucideDatabase" },
  { key: "jira", label: "Jira", icon: "lucideTicket" },
  { key: "timeline", label: "Timeline", icon: "lucideCalendar" },
  { key: "about", label: "About", icon: "lucideInfo" },
];

/** Where the last-visited pane survives an app restart (see `AppSettings`-free
 *  view state: this is a UI convenience, not a persisted user setting). */
const LAST_PANE_KEY = "localtimer.settings.lastPane";
const DEFAULT_PANE: PaneKey = "appearance";

function isPaneKey(value: unknown): value is PaneKey {
  return SECTIONS.some((s) => s.key === value);
}

/** Last-visited pane, falling back to {@link DEFAULT_PANE}. */
function readLastPane(): PaneKey {
  const stored = localStorage.getItem(LAST_PANE_KEY);
  return isPaneKey(stored) ? stored : DEFAULT_PANE;
}

/**
 * The settings dialog shell: the section navigation and the layout. Every
 * pane owns its own settings domain — the Jira pane reads its connection state
 * from {@link JiraConnection}, provided here so the keychain check runs once
 * per dialog open across pane switches.
 */
@Component({
  selector: "app-settings-dialog",
  host: { class: "min-w-0" },
  providers: [
    provideIcons({
      lucideCalendar,
      lucideDatabase,
      lucideInfo,
      lucidePalette,
      lucideTicket,
    }),
    JiraConnection,
  ],
  imports: [
    NgIcon,
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmSeparator,
    AboutPane,
    AppearancePane,
    DataPane,
    JiraPane,
    TimelinePane,
  ],
  templateUrl: "./settings-dialog.component.html",
})
export class SettingsDialog {
  private readonly ref = inject(BrnDialogRef<void>);
  /**
   * Deep-link pane (ticket 03): the guard failure in the Jira sync opens the
   * dialog already on the Jira pane. `injectBrnDialogContext` reads the
   * `context` the opener passed; `undefined` for a plain (no-context) open.
   */
  private readonly paneCtx = injectBrnDialogContext<
    { pane?: PaneKey } | undefined
  >();

  readonly sections = SECTIONS;
  /** Deep-link wins; otherwise the pane the user last visited. */
  readonly activePane = signal<PaneKey>(this.paneCtx?.pane ?? readLastPane());

  setPane(key: PaneKey): void {
    this.activePane.set(key);
    localStorage.setItem(LAST_PANE_KEY, key);
  }

  close(): void {
    this.ref.close();
  }
}
