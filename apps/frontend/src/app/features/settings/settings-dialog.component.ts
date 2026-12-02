import {
  Component,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { toObservable } from "@angular/core/rxjs-interop";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideCalendar,
  lucideCheck,
  lucideDatabase,
  lucideFileDown,
  lucideFileUp,
  lucideInfo,
  lucidePalette,
  lucidePlugZap,
  lucideRefreshCw,
  lucideTicket,
  lucideUnplug,
} from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmCheckbox } from "@spartan-ng/helm/checkbox";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogService,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmLabel } from "@spartan-ng/helm/label";
import { HlmSeparator } from "@spartan-ng/helm/separator";
import { firstValueFrom } from "rxjs";
import { filter } from "rxjs/operators";
import { AppMetaService } from "../../../data/app-meta.service";
import { MAX_IMPORT_FILE_BYTES } from "../../../data/csv";
import {
  CsvService,
  ImportIssue,
  ImportResolution,
} from "../../../data/csv.service";
import { RoundingService } from "../../../data/rounding.service";
import {
  JiraService,
  isJiraError,
  type JiraUser,
} from "../../../data/jira.service";
import { TimeStore } from "../../../data/time-store";
import { dayOf, pad2 } from "../../core/time";
import { reportFailure, safeRun } from "../../shared/errors";
import { Timer } from "../timer/timer";
import {
  ACCENT_OPTIONS,
  AppSettings,
  type Accent,
  type Theme,
} from "./app-settings";
import { CsvIssueDialog } from "./csv-issue-dialog.component";

export const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

type PaneKey = "timeline" | "appearance" | "data" | "jira" | "about";

const SECTIONS: { key: PaneKey; label: string; icon: string }[] = [
  { key: "timeline", label: "Timeline", icon: "lucideCalendar" },
  { key: "appearance", label: "Appearance", icon: "lucidePalette" },
  { key: "data", label: "Data", icon: "lucideDatabase" },
  { key: "jira", label: "Jira", icon: "lucideTicket" },
  { key: "about", label: "About", icon: "lucideInfo" },
];

/** Directory picked in the last save dialog, offered as the next default. */
const LAST_EXPORT_DIR_KEY = "localtimer.lastExportDir";

/** `localtimer-YYYY-MM-DD-HHMMSS.csv`, local time. */
function exportFileName(now = new Date()): string {
  return `localtimer-${dayOf(now)}-${pad2(now.getHours())}${pad2(
    now.getMinutes(),
  )}${pad2(now.getSeconds())}.csv`;
}

@Component({
  selector: "app-settings-dialog",
  host: { class: "min-w-0" },
  providers: [
    provideIcons({
      lucideCalendar,
      lucideCheck,
      lucideDatabase,
      lucideFileDown,
      lucideFileUp,
      lucideInfo,
      lucidePalette,
      lucidePlugZap,
      lucideRefreshCw,
      lucideTicket,
      lucideUnplug,
    }),
  ],
  imports: [
    NgIcon,
    HlmButton,
    HlmCheckbox,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmLabel,
    HlmSeparator,
  ],
  template: `
    <div class="flex flex-col gap-4">
      <hlm-dialog-header>
        <div hlmDialogTitle>Settings</div>
      </hlm-dialog-header>

      <div class="grid grid-cols-[10rem_1px_minmax(0,1fr)] gap-x-3">
        <nav class="flex flex-col gap-1" aria-label="Settings sections">
          @for (sec of sections; track sec.key) {
            <button
              hlmBtn
              variant="ghost"
              class="w-full justify-start"
              [class]="
                activePane() === sec.key
                  ? 'bg-muted font-medium text-foreground'
                  : 'text-muted-foreground'
              "
              [attr.aria-current]="activePane() === sec.key ? 'true' : null"
              (click)="setPane(sec.key)">
              <ng-icon [name]="sec.icon" />
              {{ sec.label }}
            </button>
          }
        </nav>
        <hlm-separator orientation="vertical"></hlm-separator>

        <div class="flex min-h-[13rem] flex-col gap-4">
          @switch (activePane()) {
            @case ("timeline") {
              <div class="flex flex-col gap-2">
                <span hlmLabel>Core working time</span>
                <div class="flex items-center gap-2">
                  <input
                    type="time"
                    class="h-8 rounded-md border bg-background px-2 text-sm tabular-nums"
                    [value]="s.coreStart()"
                    [attr.aria-label]="'Core working time start'"
                    (change)="onCoreTime('start', $event)" />
                  <span class="text-muted-foreground">–</span>
                  <input
                    type="time"
                    class="h-8 rounded-md border bg-background px-2 text-sm tabular-nums"
                    [value]="s.coreEnd()"
                    [attr.aria-label]="'Core working time end'"
                    (change)="onCoreTime('end', $event)" />
                </div>
                @if (coreError(); as err) {
                  <p class="text-xs text-destructive">{{ err }}</p>
                }
                <p class="-mt-1 text-xs text-muted-foreground">
                  Highlighted on the day and week time axis; the view starts
                  centered on it.
                </p>
              </div>
              <div class="flex items-center gap-2 text-sm">
                <hlm-checkbox
                  inputId="weekend-visible"
                  aria-label="Show weekends in the week view"
                  [checked]="s.weekendVisible()"
                  (checkedChange)="onWeekend($event)"></hlm-checkbox>
                <label hlmLabel for="weekend-visible">
                  Show weekends in the week view
                </label>
              </div>
              <div class="flex flex-col gap-2">
                <div class="flex items-center gap-2 text-sm">
                  <hlm-checkbox
                    inputId="rounding-enabled"
                    aria-label="Round tracked time to a billable increment"
                    [checked]="s.roundingEnabled()"
                    (checkedChange)="onRoundingEnabled($event)"></hlm-checkbox>
                  <label hlmLabel for="rounding-enabled">
                    Round tracked time to a billable increment
                  </label>
                </div>
                @if (s.roundingEnabled()) {
                  <div class="flex flex-col gap-2">
                    <div class="flex items-center gap-2">
                      <span hlmLabel>Increment</span>
                      <select
                        class="h-8 rounded-md border bg-background px-2 text-sm"
                        aria-label="Rounding increment"
                        (change)="onRoundingIncrement($event)">
                        @for (p of incrementPresets; track p) {
                          <option
                            [value]="p"
                            [selected]="isPresetSelected(p)">{{ p }} min</option>
                        }
                        <option
                          value="custom"
                          [selected]="incrementSelectValue() === 'custom'">Custom…</option>
                      </select>
                      @if (incrementSelectValue() === "custom") {
                        <input
                          type="number"
                          min="1"
                          step="1"
                          class="h-8 w-20 rounded-md border bg-background px-2 text-sm tabular-nums"
                          aria-label="Custom rounding increment (minutes)"
                          [value]="s.roundingIncrement()"
                          (change)="onCustomIncrement($event)" />
                      }
                    </div>
                    <div class="flex items-center gap-2">
                      <span hlmLabel>Mode</span>
                      <select
                        class="h-8 rounded-md border bg-background px-2 text-sm"
                        aria-label="Rounding mode"
                        [value]="s.roundingMode()"
                        (change)="onRoundingMode($event)">
                        <option value="up">Round up</option>
                        <option value="down">Round down</option>
                        <option value="nearest">Round to nearest</option>
                      </select>
                    </div>
                    <button
                      hlmBtn
                      variant="outline"
                      size="sm"
                      [disabled]="recomputing()"
                      (click)="onRecomputeAll()">
                      <ng-icon name="lucideRefreshCw" />
                      {{ recomputing() ? "Recomputing…" : "Recompute all" }}
                    </button>
                  </div>
                }
              </div>
            }
            @case ("appearance") {
              <div class="flex flex-col gap-2">
                <span hlmLabel>Theme</span>
                <div
                  class="grid grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5"
                  role="radiogroup"
                  aria-label="Theme">
                  @for (o of themeOptions; track o.value) {
                    <button
                      role="radio"
                      [attr.aria-checked]="s.theme() === o.value"
                      class="rounded-[5px] px-2 py-1.5 text-sm transition-colors"
                      [class]="
                        s.theme() === o.value
                          ? 'bg-background font-medium text-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      "
                      (click)="onTheme(o.value)">
                      {{ o.label }}
                    </button>
                  }
                </div>
              </div>

              <div class="flex flex-col gap-2">
                <span hlmLabel>Accent</span>
                <div class="grid grid-cols-2 gap-1.5">
                  @for (a of accentOptions; track a.value) {
                    <button
                      class="flex items-center gap-2 rounded-md border p-2 text-sm transition-colors"
                      [class]="
                        s.accent() === a.value
                          ? 'border-primary bg-primary/5'
                          : 'hover:bg-muted'
                      "
                      [attr.aria-pressed]="s.accent() === a.value"
                      (click)="onAccent(a.value)">
                      <span
                        class="size-4 shrink-0 rounded-full"
                        [style.background]="a.swatch"></span>
                      <span class="flex-1 text-left">{{ a.label }}</span>
                      @if (s.accent() === a.value) {
                        <ng-icon name="lucideCheck" class="size-3.5" />
                      }
                    </button>
                  }
                </div>
              </div>
            }
            @case ("data") {
              <p class="text-xs text-muted-foreground">
                CSV in and out of your time entries
              </p>
              <div class="flex gap-2">
                <button
                  hlmBtn
                  variant="secondary"
                  size="sm"
                  class="flex-1"
                  [disabled]="!hasEntries()"
                  (click)="exportCsv()">
                  <ng-icon name="lucideFileDown" /> Export
                </button>
                <button
                  hlmBtn
                  variant="secondary"
                  size="sm"
                  class="flex-1"
                  [disabled]="importing()"
                  (click)="openImport()">
                  <ng-icon name="lucideFileUp" /> Import
                </button>
              </div>
            }
            @case ("jira") {
              <div class="flex flex-col gap-1">
                <div class="flex items-center gap-2 text-sm">
                  <hlm-checkbox
                    inputId="jira-mode"
                    aria-label="Jira Mode"
                    [checked]="s.jiraMode()"
                    [disabled]="jiraLocked()"
                    (checkedChange)="onJiraMode($event)"></hlm-checkbox>
                  <label hlmLabel for="jira-mode">Jira Mode</label>
                </div>
                <p class="-mt-1 text-xs text-muted-foreground">
                  Jira verbinden und Worklogs synchronisieren – für jeden
                  Eintrag einen Ticket-Key erfassen.
                </p>
              </div>

              @if (s.jiraMode()) {
                <div class="flex flex-col gap-3">
                  <div class="flex flex-col gap-2">
                    <span hlmLabel>Base URL</span>
                    <input
                      type="text"
                      class="h-8 rounded-md border bg-background px-2 text-sm"
                      aria-label="Jira Base URL"
                      autocomplete="off"
                      autocorrect="off"
                      spellcheck="false"
                      [value]="s.jiraBase()"
                      placeholder="https://<your-jira-url>"
                      (change)="onJiraBase($event)" />
                  </div>

                  @if (jiraConnected()) {
                    <div class="flex items-center gap-3">
                      @if (jiraAvatar(); as url) {
                        <img
                          [src]="url"
                          width="40"
                          height="40"
                          class="size-10 shrink-0 rounded-full object-cover"
                          alt="Jira avatar" />
                      } @else if (avatarOk() && jiraUser()?.avatarUrl; as url) {
                        <img
                          [src]="url"
                          width="40"
                          height="40"
                          class="size-10 shrink-0 rounded-full object-cover"
                          alt="Jira avatar"
                          (error)="onAvatarError()" />
                      } @else {
                        <span
                          class="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-base font-medium text-primary-foreground"
                          aria-hidden="true">
                          {{ jiraInitial() }}
                        </span>
                      }
                      <div class="flex min-w-0 flex-col gap-0.5">
                        <span class="min-w-0 truncate text-sm font-medium">
                          {{ jiraUser()?.displayName ?? "Jira user" }}
                        </span>
                        @if (jiraUser()?.email; as email) {
                          <span
                            class="min-w-0 truncate text-xs text-muted-foreground"
                            >{{ email }}</span
                          >
                        }
                      </div>
                      <span
                        class="ml-auto shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
                        >Connected</span
                      >
                    </div>
                    <button
                      hlmBtn
                      variant="outline"
                      size="sm"
                      class="w-full"
                      (click)="onDisconnect()">
                      <ng-icon name="lucideUnplug" /> Disconnect
                    </button>
                  } @else {
                    <div class="flex flex-col gap-2">
                      <span hlmLabel>Personal Access Token</span>
                      <div class="flex gap-2">
                        <input
                          type="password"
                          class="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
                          aria-label="Jira Personal Access Token"
                          autocomplete="off"
                          autocorrect="off"
                          spellcheck="false"
                          [value]="jiraPat()"
                          (input)="onJiraPatInput($event)" />
                        <button
                          hlmBtn
                          variant="secondary"
                          size="sm"
                          class="shrink-0"
                          [disabled]="jiraBusy() || jiraPat().trim() === ''"
                          (click)="onTestConnection()">
                          <ng-icon name="lucidePlugZap" />
                          {{ jiraBusy() ? "Testing…" : "Test connection" }}
                        </button>
                      </div>
                      @if (jiraError(); as err) {
                        <p class="-mt-1 text-xs text-destructive">{{ err }}</p>
                      }
                    </div>
                  }
                </div>
              }
            }
            @case ("about") {
              <p class="text-xs text-muted-foreground">About Localtimer</p>
              <div class="flex flex-col gap-2">
                <div class="flex items-baseline justify-between text-sm">
                  <span class="text-muted-foreground">Version</span>
                  <span class="inline-flex items-center gap-1.5 tabular-nums">
                    {{ meta.version() || "…" }}
                    @if (meta.preRelease(); as pre) {
                      <span class="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium leading-none text-primary">{{ pre }}</span>
                    }
                  </span>
                </div>
                @if (meta.meta()?.build; as build) {
                  <div class="flex items-baseline justify-between text-sm">
                    <span class="text-muted-foreground">Build</span>
                    <span class="tabular-nums">#{{ build }}</span>
                  </div>
                }
                @if (meta.meta()?.buildDate; as date) {
                  <div class="flex items-baseline justify-between text-sm">
                    <span class="text-muted-foreground">Build date</span>
                    <span class="tabular-nums">{{ date }}</span>
                  </div>
                }
                @if (meta.meta()?.commit; as commit) {
                  <div class="flex items-baseline justify-between text-sm">
                    <span class="text-muted-foreground">Commit</span>
                    <span class="tabular-nums">{{ commit.slice(0, 7) }}</span>
                  </div>
                }
              </div>
            }
          }
        </div>
      </div>

      <hlm-dialog-footer>
        <div class="flex-1"></div>
        <button hlmBtn size="sm" (click)="close()">Done</button>
      </hlm-dialog-footer>

      <input
        #importFile
        type="file"
        accept=".csv,text/csv"
        class="hidden"
        (change)="onImportFile($event)" />
    </div>
  `,
})
export class SettingsDialog {
  readonly s = inject(AppSettings);
  readonly meta = inject(AppMetaService);
  private readonly ref = inject(BrnDialogRef<void>);
  private readonly dialog = inject(HlmDialogService);
  private readonly csv = inject(CsvService);
  private readonly store = inject(TimeStore);
  private readonly timer = inject(Timer);
  private readonly jira = inject(JiraService);
  private readonly rounding = inject(RoundingService);
  private readonly importFile =
    viewChild.required<ElementRef<HTMLInputElement>>("importFile");
  readonly sections = SECTIONS;
  readonly activePane = signal<PaneKey>("timeline");
  /**
   * Deep-link pane (ticket 03): the guard failure in the Jira sync opens the
   * dialog already on the Jira pane. `injectBrnDialogContext` reads the
   * `context` the opener passed; `undefined` for a plain (no-context) open.
   */
  private readonly paneCtx = injectBrnDialogContext<
    { pane?: PaneKey } | undefined
  >();
  readonly themeOptions = THEME_OPTIONS;
  readonly accentOptions = ACCENT_OPTIONS;
  /** The preset increments offered by the picker; anything else is "custom". */
  readonly incrementPresets = [5, 10, 15, 30, 60];
  /** The select's value: the current increment when it matches a preset, else "custom". */
  readonly incrementSelectValue = computed(() =>
    this.incrementPresets.includes(this.s.roundingIncrement())
      ? String(this.s.roundingIncrement())
      : "custom",
  );
  /** Whether a preset option is the currently selected one (for [selected]). */
  isPresetSelected(p: number): boolean {
    return this.incrementSelectValue() === String(p);
  }
  /** True while the "Recompute all" sweep is running. */
  readonly recomputing = signal(false);
  /** DB may hold entries outside the loaded window, so this is a dedicated signal. */
  readonly hasEntries = computed(() => this.store.hasEntries());
  /** True while an import is running (issue dialogs may be open). */
  readonly importing = signal(false);
  /** Validation message for the core time inputs; null when consistent. */
  readonly coreError = signal<string | null>(null);
  /**
   * The Jira toggle is locked while a session runs: the key of the running
   * entry stays editable in the timer until it is stopped, and switching
   * the mode mid-run would hide the field out from under it.
   */
  readonly jiraLocked = computed(() => this.timer.running() !== null);

  // Jira pane — connection state. The PAT input value is held in a signal
  // for the two-way-ish binding only; it is cleared after every test and
  // the dialog is destroyed on close, so the token is never echoed back.
  readonly jiraUser = signal<JiraUser | null>(null);
  readonly jiraConnected = signal(false);
  readonly jiraPat = signal("");
  readonly jiraError = signal<string | null>(null);
  readonly jiraBusy = signal(false);
  /**
   * Avatar data URL fetched in Rust with the Bearer PAT (the webview <img>
   * cannot carry the header; the instance would answer with a placeholder).
   * null = no avatar or fetch failed → the direct avatarUrl / initials
   * fallbacks carry it.
   */
  readonly jiraAvatar = signal<string | null>(null);
  /** Avatar <img> load state — false after an onerror (SSO-gated image). */
  readonly avatarOk = signal(true);

  /** Initial-letter fallback when the avatar image fails to load. */
  readonly jiraInitial = computed(
    () =>
      (this.jiraUser()?.displayName ?? "").trim().charAt(0).toUpperCase() ||
      "J",
  );
  /** Run the Jira connection check at most once per dialog open. */
  private jiraConnectionChecked = false;

  constructor() {
    // Deep-link: open on the pane the caller requested (default timeline).
    if (this.paneCtx?.pane) this.activePane.set(this.paneCtx.pane);
    // The Jira check reads the PAT from the OS keychain — on macOS that
    // raises an unlock prompt. Deferring it to the Jira pane keeps the prompt
    // out of every other settings open (setPane fires it on tab switch).
    if (this.activePane() === "jira") this.checkJiraConnection();
  }

  /**
   * The keychain entry is the source of truth for "connected"; the /myself
   * fetch is best-effort — a dead network at dialog-open is not an error
   * the user triggered, so the initial-letter fallback carries it.
   */
  private checkJiraConnection(): void {
    if (this.jiraConnectionChecked) return;
    this.jiraConnectionChecked = true;
    safeRun("Failed to check Jira connection", async () => {
      // The saved base URL arrives asynchronously (AppSettings reads the
      // settings DB in its constructor). Wait for it only if it has not
      // landed yet — the check can fire late (on the Jira tab switch), so a
      // completed read must not block on a change that already happened.
      if (!this.s.loaded()) {
        await firstValueFrom(
          toObservable(this.s.loaded).pipe(filter((loaded) => loaded)),
        );
      }
      const status = await this.jira.patStatus();
      if (!status.connected) return;
      this.jiraConnected.set(true);
      const base = this.s.jiraBase();
      const user = await this.jira.testConnection(base).catch(() => null);
      this.jiraUser.set(user);
      // Best-effort like the user fetch: a dead network just keeps the
      // fallback avatar, it is not an error the user triggered.
      this.jiraAvatar.set(
        user ? await this.jira.getAvatar(base).catch(() => null) : null,
      );
    });
  }

  onJiraBase(e: Event): void {
    this.s.setJiraBase((e.target as HTMLInputElement).value);
  }

  onJiraPatInput(e: Event): void {
    this.jiraPat.set((e.target as HTMLInputElement).value);
  }

  /**
   * Test the connection with the entered PAT. The PAT is persisted to the
   * Keychain only if the test succeeds (the service orchestrates
   * save → test → delete-on-failure), so a wrong token never sticks.
   */
  async onTestConnection(): Promise<void> {
    const pat = this.jiraPat().trim();
    if (pat === "" || this.jiraBusy()) return;
    this.jiraBusy.set(true);
    this.jiraError.set(null);
    try {
      const base = this.s.jiraBase();
      const user = await this.jira.connect(base, pat);
      const avatar = await this.jira.getAvatar(base).catch(() => null);
      this.avatarOk.set(true);
      this.jiraUser.set(user);
      this.jiraAvatar.set(avatar);
      this.jiraConnected.set(true);
      this.jiraPat.set(""); // never keep the token in the UI
    } catch (err) {
      this.jiraError.set(isJiraError(err) ? err.message : "Connection failed");
    } finally {
      this.jiraBusy.set(false);
    }
  }

  /** Removes the PAT from the Keychain. Server-side the token stays valid
   *  until deleted in the Jira UI (a PAT cannot revoke itself via REST). */
  onDisconnect(): void {
    safeRun("Failed to disconnect Jira", async () => {
      await this.jira.disconnect();
      this.jiraConnected.set(false);
      this.jiraUser.set(null);
      this.jiraAvatar.set(null);
    });
  }

  onAvatarError(): void {
    // The instance SSO may 401 the avatar outside its session — the
    // initial-letter circle is the specced fallback.
    this.avatarOk.set(false);
  }

  setPane(key: PaneKey): void {
    this.activePane.set(key);
    if (key === "jira") this.checkJiraConnection();
  }

  onTheme(v: Theme): void {
    this.s.setTheme(v);
  }

  onAccent(a: Accent): void {
    this.s.setAccent(a);
  }

  onCoreTime(which: "start" | "end", e: Event): void {
    const value = (e.target as HTMLInputElement).value;
    const ok = this.s.setCoreTimes(
      which === "start" ? value : this.s.coreStart(),
      which === "end" ? value : this.s.coreEnd(),
    );
    this.coreError.set(ok ? null : "Start must be before end");
  }

  onWeekend(checked: boolean): void {
    this.s.setWeekendVisible(checked);
  }

  onRoundingEnabled(enabled: boolean): void {
    this.s.setRoundingEnabled(enabled);
  }

  /** Preset pick: persist it. "Custom…" leaves the value to the number input. */
  onRoundingIncrement(e: Event): void {
    const v = (e.target as HTMLSelectElement).value;
    if (v === "custom") return;
    this.s.setRoundingIncrement(Number(v));
  }

  onCustomIncrement(e: Event): void {
    this.s.setRoundingIncrement(Number((e.target as HTMLInputElement).value));
  }

  onRoundingMode(e: Event): void {
    const v = (e.target as HTMLSelectElement).value;
    if (v === "up" || v === "down" || v === "nearest") {
      this.s.setRoundingMode(v);
    }
  }

  /**
   * The manual full sweep (ticket 03): recompute billed for every entry under
   * the current rate, refresh the store so the stale markers clear, and toast
   * the count touched. Disabled while running.
   */
  onRecomputeAll(): void {
    if (this.recomputing()) return;
    this.recomputing.set(true);
    void this.rounding
      .recomputeAll()
      .then(async (n) => {
        await this.store.refresh();
        toast.success(`Recomputed billed time for ${n} entries`);
      })
      .catch((err) => reportFailure("Recompute failed", err))
      .finally(() => this.recomputing.set(false));
  }

  onJiraMode(enabled: boolean): void {
    if (this.jiraLocked()) return; // the checkbox is disabled anyway; the guard is the snap-back
    this.s.setJiraMode(enabled);
  }

  exportCsv(): void {
    void this.csv
      .exportText()
      .then((text) =>
        "__TAURI_INTERNALS__" in window
          ? this.nativeExport(text)
          : this.browserExport(text),
      )
      .catch((err) => {
        console.error(err);
        toast.error("Export failed");
      });
  }

  private async nativeExport(text: string): Promise<void> {
    const name = exportFileName();
    const lastDir = localStorage.getItem(LAST_EXPORT_DIR_KEY);
    const path = await this.csv.nativeSave(
      text,
      lastDir ? `${lastDir}/${name}` : name,
    );
    if (!path) {
      toast.info("Export cancelled");
      return;
    }
    // Forward slashes: rfd accepts them on Windows too.
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    if (cut > 0) {
      localStorage.setItem(LAST_EXPORT_DIR_KEY, path.slice(0, cut));
    }
    toast.success(`Exported ${path}`);
  }

  private browserExport(text: string): void {
    const name = exportFileName();
    const url = URL.createObjectURL(
      new Blob([text], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${name}`);
  }

  openImport(): void {
    this.importFile().nativeElement.click();
  }

  async onImportFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    // Guarded before the read: an over-cap file would bloat the render
    // process long before any validation runs.
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      toast.error(
        `Import aborted — file is over the ${
          MAX_IMPORT_FILE_BYTES / (1024 * 1024)
        } MiB cap`,
      );
      return;
    }
    this.importing.set(true);
    try {
      const res = await this.csv.importText(
        await file.text(),
        (issue) => this.openIssueDialog(issue),
        file.name,
      );
      await this.store.refresh();
      if (res.cancelled) {
        toast.warning(
          `Import stopped — ${res.imported} entries imported so far`,
        );
      } else if (res.skipped > 0 || res.fixed > 0) {
        const bits = [
          res.fixed > 0 ? `fixed ${res.fixed}` : null,
          res.skipped > 0 ? `skipped ${res.skipped}` : null,
        ]
          .filter((b) => b !== null)
          .join(", ");
        toast.success(`Imported ${res.imported} entries (${bits})`);
      } else {
        toast.success(`Imported ${res.imported} entries`);
      }
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : "Import failed");
    } finally {
      this.importing.set(false);
    }
  }

  /**
   * Open the row-issue dialog and wait for its resolution. Dismissing it
   * (Esc / backdrop) resolves as a cancel of the whole import.
   */
  private openIssueDialog(issue: ImportIssue): Promise<ImportResolution> {
    const ref = this.dialog.open<ImportResolution | undefined>(CsvIssueDialog, {
      context: { issue },
    });
    return firstValueFrom(ref.closed$).then((r) => r ?? { kind: "cancel" });
  }

  close(): void {
    this.ref.close();
  }
}
