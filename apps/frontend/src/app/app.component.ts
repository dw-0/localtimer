import { Component, inject } from "@angular/core";
import { AppSettings } from "./features/settings/app-settings";
import { HomeView } from "./home.component";

@Component({
  selector: "app-root",
  imports: [HomeView],
  template: ` <app-home /> `,
})
export class AppComponent {
  // Constructed at bootstrap so the persisted theme applies on launch.
  constructor() {
    inject(AppSettings);
  }
}
