import { computed, inject, signal } from "@angular/core";
import { toObservable } from "@angular/core/rxjs-interop";
import { firstValueFrom } from "rxjs";
import { filter } from "rxjs/operators";
import {
  JiraService,
  isJiraError,
  type JiraUser,
} from "../../../data/jira.service";
import { safeRun } from "../../shared/errors";
import { AppSettings } from "./app-settings";

/**
 * The settings dialog's Jira connection state: keychain status, the /myself
 * identity, the fetched avatar, the typed PAT and the failure text — plus the
 * one check-per-open gate. JiraService owns how a connection happens (base
 * resolution, keychain writes, the error taxonomy); this owns what the pane
 * shows while it happens.
 *
 * One instance per dialog open: the pane is destroyed when the user switches
 * sections, and re-running the check would raise the macOS keychain unlock
 * prompt again on every tab switch.
 */
export class JiraConnection {
  private readonly jira = inject(JiraService);
  private readonly s = inject(AppSettings);

  readonly user = signal<JiraUser | null>(null);
  readonly connected = signal(false);
  /** The typed PAT, for the two-way-ish binding only — cleared after a test. */
  readonly pat = signal("");
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  /**
   * Avatar data URL fetched in Rust with the Bearer PAT (the webview <img>
   * cannot carry the header; the instance would answer with a placeholder).
   * null = no avatar or fetch failed → the direct avatarUrl / initials
   * fallbacks carry it.
   */
  readonly avatar = signal<string | null>(null);
  /** Avatar <img> load state — false after an onerror (SSO-gated image). */
  readonly avatarOk = signal(true);

  /** Initial-letter fallback when the avatar image fails to load. */
  readonly initial = computed(
    () =>
      (this.user()?.displayName ?? "").trim().charAt(0).toUpperCase() || "J",
  );

  /** Run the Jira connection check at most once per dialog open. */
  private checked = false;

  /**
   * The keychain entry is the source of truth for "connected"; the /myself
   * fetch is best-effort — a dead network at dialog-open is not an error the
   * user triggered, so the initial-letter fallback carries it.
   */
  check(): void {
    if (this.checked) return;
    this.checked = true;
    safeRun("Failed to check Jira connection", async () => {
      // The saved base URL arrives asynchronously (AppSettings reads the
      // settings DB in its constructor). Wait for it only if it has not
      // landed yet — the check can fire late (on the Jira pane switch), so a
      // completed read must not block on a change that already happened.
      if (!this.s.loaded()) {
        await firstValueFrom(
          toObservable(this.s.loaded).pipe(filter((loaded) => loaded)),
        );
      }
      const status = await this.jira.patStatus();
      if (!status.connected) return;
      this.connected.set(true);
      const user = await this.jira.testConnection().catch(() => null);
      this.user.set(user);
      // Best-effort like the user fetch: a dead network just keeps the
      // fallback avatar, it is not an error the user triggered.
      this.avatar.set(
        user ? await this.jira.getAvatar().catch(() => null) : null,
      );
    });
  }

  setPat(value: string): void {
    this.pat.set(value);
  }

  /**
   * Test the connection with the entered PAT. The PAT is persisted to the
   * Keychain only if the test succeeds (the service orchestrates
   * save → test → delete-on-failure), so a wrong token never sticks.
   */
  async test(): Promise<void> {
    const pat = this.pat().trim();
    if (pat === "" || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const user = await this.jira.connect(pat);
      const avatar = await this.jira.getAvatar().catch(() => null);
      this.avatarOk.set(true);
      this.user.set(user);
      this.avatar.set(avatar);
      this.connected.set(true);
      this.pat.set(""); // never keep the token in the UI
    } catch (err) {
      this.error.set(isJiraError(err) ? err.message : "Connection failed");
    } finally {
      this.busy.set(false);
    }
  }

  /** Removes the PAT from the Keychain. Server-side the token stays valid
   *  until deleted in the Jira UI (a PAT cannot revoke itself via REST). */
  disconnect(): void {
    safeRun("Failed to disconnect Jira", async () => {
      await this.jira.disconnect();
      this.connected.set(false);
      this.user.set(null);
      this.avatar.set(null);
    });
  }

  /** The instance SSO may 401 the avatar outside its session — the
   *  initial-letter circle is the specced fallback. */
  reportAvatarError(): void {
    this.avatarOk.set(false);
  }
}
