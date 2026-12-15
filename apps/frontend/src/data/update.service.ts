import { Injectable, computed, inject, signal } from "@angular/core";
import { safeRun } from "../app/shared/errors";
import { AppMetaService } from "./app-meta.service";

/** A newer release than the running build: what to show, and where to get it. */
export interface UpdateInfo {
  version: string;
  url: string;
  date: string | null;
}

/** The GitHub repo behind Localtimer: its releases are the update feed, and
 *  its commit/release pages are the About pane's links. */
export const GITHUB_REPO = "dw-0/localtimer";
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;

/** One GitHub release, the shape the feed endpoint returns. */
interface GitHubRelease {
  tag_name: string;
  html_url: string;
  published_at: string | null;
  draft: boolean;
}

/** `1.2.3-beta.1` → `[1, 2, 3]`. Missing components count as 0. */
function core(version: string): number[] {
  return version
    .split("-")[0]
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
}

/** `1.2.3-beta.1` → `beta.1`; `1.2.3` → null. */
function preRelease(version: string): string | null {
  return /-(.+)$/.exec(version)?.[1] ?? null;
}

/** True when `latest` is a newer build than `current` (semver-ish ordering). */
export function isNewer(latest: string, current: string): boolean {
  const a = core(latest);
  const b = core(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }

  const preA = preRelease(latest);
  const preB = preRelease(current);
  if (preA === preB) return false;
  // Same numbers: a release outranks any prerelease of itself.
  if (preA === null) return true;
  if (preB === null) return false;
  // Same family (beta.N vs beta.M) compares numerically; different families
  // fall back to the alphabet, which happens to read alpha < beta < rc.
  const numA = /(\d+)$/.exec(preA)?.[1];
  const numB = /(\d+)$/.exec(preB)?.[1];
  if (numA !== undefined && numB !== undefined)
    return Number.parseInt(numA, 10) > Number.parseInt(numB, 10);
  return preA > preB;
}

/** The tag without its `v` prefix, so `v0.2.0` compares against `0.2.0`. */
function stripTagPrefix(tag: string): string {
  return tag.startsWith("v") ? tag.slice(1) : tag;
}

/**
 * Whether a newer release exists. Nothing here installs anything — Localtimer
 * has no updater, so the whole feature is telling the user and handing them a
 * link. The check runs once per launch and stays silent on failure: a
 * unreachable feed must never look like an error the user caused.
 */
@Injectable({ providedIn: "root" })
export class UpdateService {
  private readonly meta = inject(AppMetaService);
  private readonly latest = signal<UpdateInfo | null>(null);

  /** The newer release, or null when this build is current (or unknown). */
  readonly update = computed(() => {
    const latest = this.latest();
    const current = this.meta.version();
    if (!latest || !current) return null;
    return isNewer(latest.version, current) ? latest : null;
  });

  constructor() {
    safeRun("Could not check for updates", async () => {
      const res = await fetch(
        `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=10`,
        { headers: { Accept: "application/vnd.github+json" } },
      );
      if (!res.ok) return;
      const releases = (await res.json()) as GitHubRelease[];
      // Not `/releases/latest`: that endpoint drops prereleases, so a beta
      // track would hear about nothing until the first stable. Pick the newest
      // non-draft by version instead of by publish date.
      let best: UpdateInfo | null = null;
      for (const release of releases) {
        if (release.draft) continue;
        const info: UpdateInfo = {
          version: stripTagPrefix(release.tag_name),
          url: release.html_url,
          date: release.published_at,
        };
        if (!best || isNewer(info.version, best.version)) best = info;
      }
      if (best) this.latest.set(best);
    });
  }
}
