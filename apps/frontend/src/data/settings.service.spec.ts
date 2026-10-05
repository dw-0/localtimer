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
    expect(await settings.get("accent")).toBeNull();
    expect(await settings.get("theme")).toBeNull();
  });

  it("stores and returns values", async () => {
    await settings.set("accent", "moss");
    expect(await settings.get("accent")).toBe("moss");
    await settings.set("theme", "dark");
    expect(await settings.get("theme")).toBe("dark");
  });

  it("delete removes the row", async () => {
    await settings.set("accent", "moss");
    await settings.delete("accent");
    expect(await settings.get("accent")).toBeNull();
    // deleting an unset key is a no-op
    await expect(settings.delete("accent")).resolves;
  });

  it("overwrites on repeated set", async () => {
    await settings.set("accent", "sky");
    await settings.set("accent", "slate");
    expect(await settings.get("accent")).toBe("slate");
    const rows = await exec.select<{ key: string }>(
      "SELECT key FROM settings WHERE key = 'accent'",
    );
    expect(rows).toHaveLength(1);
  });
});
