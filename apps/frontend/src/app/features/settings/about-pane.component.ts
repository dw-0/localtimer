import { Component, inject } from "@angular/core";
import { AppMetaService } from "../../../data/app-meta.service";

/** The settings dialog's About pane: the version and build stamp of the
 *  running binary. */
@Component({
  selector: "app-about-pane",
  host: { class: "flex min-w-0 flex-col gap-4" },
  templateUrl: "./about-pane.component.html",
})
export class AboutPane {
  readonly meta = inject(AppMetaService);
}
