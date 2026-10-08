import { Component, inject } from "@angular/core";
import { AppSettings } from "./features/settings/app-settings";
import { HomeView } from "./home.component";
import { PrototypeDialogsView } from "./prototype/prototype-dialogs.component";

const SHOW_PROTO = new URLSearchParams(window.location.search).has("proto");

@Component({
  selector: "app-root",
  imports: [HomeView, PrototypeDialogsView],
  template: `@if (SHOW) {
      <app-prototype-dialogs />
    } @else {
      <app-home />
    }`,
})
export class AppComponent {
  readonly SHOW = SHOW_PROTO;
  // Constructed at bootstrap so the persisted theme applies on launch.
  constructor() {
    inject(AppSettings);
  }
}
