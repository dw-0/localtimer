import { Component } from "@angular/core";
import { HomeView } from "./home.component";

@Component({
  selector: "app-root",
  imports: [HomeView],
  template: `
    <app-home />
  `,
})
export class AppComponent {}
