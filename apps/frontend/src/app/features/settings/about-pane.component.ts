import { Component, inject } from "@angular/core";
import { HlmButton } from "@spartan-ng/helm/button";
import { AppMetaService } from "../../../data/app-meta.service";
import { UpdateService } from "../../../data/update.service";
import { safeRun } from "../../shared/errors";

/** The settings dialog's About pane: the version and build stamp of the
 *  running binary, plus the newer release the update check found (Localtimer
 *  has no updater — this only hands over the download link). */
@Component({
  selector: "app-about-pane",
  host: { class: "flex min-w-0 flex-col gap-4" },
  imports: [HlmButton],
  templateUrl: "./about-pane.component.html",
})
export class AboutPane {
  readonly meta = inject(AppMetaService);
  readonly updates = inject(UpdateService);

  /** Opens the release page in the system browser; the app has no updater. */
  openRelease(url: string): void {
    safeRun("Could not open the release page", async () => {
      const { open } = await import("@tauri-apps/plugin-shell");
      await open(url);
    });
  }
}
