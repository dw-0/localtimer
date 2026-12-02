import { Injectable, computed, inject, signal } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
import { safeRun } from "../app/shared/errors";

/** Version + build metadata, baked into the binary at build time. */
export interface AppMeta {
  version: string;
  build: string | null;
  buildDate: string | null;
  commit: string | null;
}

@Injectable({ providedIn: "root" })
export class AppMetaService {
  readonly meta = signal<AppMeta | null>(null);
  /** True once the first fetch has settled (success or failure). */
  readonly loaded = signal(false);
  readonly version = computed(() => this.meta()?.version ?? "");
  /** `1.1.0-beta.1` → `beta`; null for plain release versions. */
  readonly preRelease = computed(() => {
    const m = this.version().match(/-(alpha|beta|rc)(\.\d+)?$/);
    return m ? m[1] : null;
  });

  constructor() {
    safeRun("Failed to load app version", async () => {
      const raw = await invoke<{
        version: string;
        build: string | null;
        build_date: string | null;
        commit: string | null;
      }>("app_meta");
      this.meta.set({
        version: raw.version,
        build: raw.build,
        buildDate: raw.build_date,
        commit: raw.commit,
      });
      this.loaded.set(true);
    });
  }
}
