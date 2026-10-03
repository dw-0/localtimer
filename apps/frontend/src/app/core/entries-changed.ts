import { Injectable, signal } from "@angular/core";

/** UI-level event: a tracked entry was written. The entry list reloads from this. */
@Injectable({ providedIn: "root" })
export class EntriesChanged {
  readonly version = signal(0);

  bump(): void {
    this.version.update((v) => v + 1);
  }
}
