import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "./executor";
import { SettingsService } from "./settings.service";

describe("SettingsService", () => {
  let exec: NodeSqliteExecutor;
  let settings: SettingsService;

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    settings = TestBed.inject(SettingsService);
  });

  it("returns null for unset keys (defaults live with the reader)", async () => {
    expect(await settings.get("rounding")).toBeNull();
    expect(await settings.get("theme")).toBeNull();
  });

  it("stores and returns values", async () => {
    await settings.set("rounding", "900");
    expect(await settings.get("rounding")).toBe("900");
    await settings.set("theme", "dark");
    expect(await settings.get("theme")).toBe("dark");
  });

  it("overwrites on repeated set", async () => {
    await settings.set("rounding", "off");
    await settings.set("rounding", "3600");
    expect(await settings.get("rounding")).toBe("3600");
    const rows = await exec.select<{ key: string }>(
      "SELECT key FROM settings WHERE key = 'rounding'",
    );
    expect(rows).toHaveLength(1);
  });
});
