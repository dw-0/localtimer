import { Component, effect, inject } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideExternalLink } from "@ng-icons/lucide";
import { simpleGithub } from "@ng-icons/simple-icons";
import { HlmButton } from "@spartan-ng/helm/button";
import { AppMetaService } from "../../../data/app-meta.service";
import { GitHubPresenceService } from "../../../data/github-presence.service";
import {
  GITHUB_REPO_URL,
  UpdateService,
} from "../../../data/update.service";
import { safeRun } from "../../shared/errors";

/** The settings dialog's About pane: the version and build stamp of the
 *  running binary, plus the newer release the update check found (Localtimer
 *  has no updater — this only hands over the download link). Version, commit
 *  and the repo itself link out to GitHub via the system browser. */
@Component({
  selector: "app-about-pane",
  host: { class: "flex min-w-0 flex-col gap-4" },
  providers: [provideIcons({ lucideExternalLink, simpleGithub })],
  imports: [HlmButton, NgIcon],
  templateUrl: "./about-pane.component.html",
})
export class AboutPane {
  readonly meta = inject(AppMetaService);
  readonly updates = inject(UpdateService);
  readonly presence = inject(GitHubPresenceService);

  constructor() {
    // The build stamp arrives async; probe GitHub as soon as it is known.
    effect(() => {
      this.presence.ensure(
        this.meta.meta()?.commit ?? null,
        this.meta.version(),
      );
    });
  }

  /** The repo home — the About pane's plain "GitHub" row. */
  readonly repoUrl = GITHUB_REPO_URL;

  /** The release page for a version; tags carry a `v` prefix. */
  releaseUrl(version: string): string {
    return `${GITHUB_REPO_URL}/releases/tag/v${version}`;
  }

  /** The exact commit page for a (full) commit hash. */
  commitUrl(commit: string): string {
    return `${GITHUB_REPO_URL}/commit/${commit}`;
  }

  /** Opens a URL in the system browser; the packaged app has no router for
   *  external pages and no updater — links are the only way out. */
  openExternal(url: string): void {
    safeRun("Could not open the link", async () => {
      const { open } = await import("@tauri-apps/plugin-shell");
      await open(url);
    });
  }
}