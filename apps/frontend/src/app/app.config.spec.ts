import { TestBed } from "@angular/core/testing";
import { bootstrapApplication } from "@angular/platform-browser";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../data/executor";
import { HomeView } from "./home.component";
import { appConfig } from "./app.config";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Boots the real appConfig in the (zoneless) test env: guards the provider
 * list itself — the production zoneless behavior is covered by the Playwright
 * e2e suite, which runs the real bootstrap from main.ts.
 */
describe("appConfig", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("boots the app and renders the home view", async () => {
    document.body.innerHTML = "<app-home></app-home>";
    await bootstrapApplication(HomeView, {
      ...appConfig,
      providers: [
        ...(appConfig.providers ?? []),
        { provide: EXECUTOR, useValue: new NodeSqliteExecutor() },
      ],
    });
    await flush();
    await flush();
    expect(document.querySelector('input[placeholder^="What are you working on"]')).toBeTruthy();
  });
});
