import { Injectable, signal, type WritableSignal } from "@angular/core";
import { GITHUB_REPO } from "./update.service";

const API = `https://api.github.com/repos/${GITHUB_REPO}`;

/**
 * Whether the running build's commit and release tag really exist on GitHub.
 * The About pane shows a link icon only once the check answered 200 — a
 * local-only commit would otherwise 404 on click. The check is
 * fire-and-forget and silent: an unreachable feed leaves the icon hidden,
 * which reads the same as "not there" and offers no retry the user could
 * trigger anyway.
 */
@Injectable({ providedIn: "root" })
export class GitHubPresenceService {
  readonly commitOnRemote = signal(false);
  readonly releaseOnRemote = signal(false);
  /** Targets probed this run — the About pane mounts repeatedly. */
  private readonly probed = new Set<string>();

  /** Probes each non-empty target at most once per app run. */
  ensure(commit: string | null, version: string): void {
    if (commit && !this.probed.has(`commit:${commit}`)) {
      this.probed.add(`commit:${commit}`);
      this.probe(`${API}/commits/${commit}`, this.commitOnRemote);
    }
    if (version && !this.probed.has(`release:${version}`)) {
      this.probed.add(`release:${version}`);
      this.probe(`${API}/releases/tags/v${version}`, this.releaseOnRemote);
    }
  }

  private probe(url: string, onto: WritableSignal<boolean>): void {
    fetch(url, { headers: { Accept: "application/vnd.github+json" } })
      .then((res) => onto.set(res.ok))
      .catch(() => undefined);
  }
}