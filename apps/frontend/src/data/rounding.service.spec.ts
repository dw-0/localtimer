import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { AppSettings } from "../app/features/settings/app-settings";
import { EntriesService } from "./entries.service";
import { EXECUTOR } from "./executor";
import { isStale } from "./rounding";
import { RoundingService } from "./rounding.service";
import { SettingsService } from "./settings.service";

describe("RoundingService", () => {
  let exec: NodeSqliteExecutor;
  let entries: EntriesService;
  let rounding: RoundingService;
  let settings: SettingsService;

  const setRate = async (
    enabled: string,
    increment: string,
    mode: string,
  ): Promise<void> => {
    await settings.set("roundingEnabled", enabled);
    await settings.set("roundingIncrement", increment);
    await settings.set("roundingMode", mode);
  };

  const billedRows = () =>
    exec.select<{
      id: number;
      billed: number | null;
      billed_increment: number | null;
      billed_mode: string | null;
    }>(
      "SELECT id, billed, billed_increment, billed_mode FROM time_entries ORDER BY id",
    );

  beforeEach(async () => {
    exec = new NodeSqliteExecutor();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();
    entries = TestBed.inject(EntriesService);
    rounding = TestBed.inject(RoundingService);
    settings = TestBed.inject(SettingsService);
  });

  it("currentRate: off or misconfigured -> null; unknown mode -> nearest", async () => {
    expect(await rounding.currentRate()).toBeNull();
    await setRate("0", "15", "nearest");
    expect(await rounding.currentRate()).toBeNull();
    await setRate("1", "0", "nearest");
    expect(await rounding.currentRate()).toBeNull();
    await setRate("1", "abc", "nearest");
    expect(await rounding.currentRate()).toBeNull();
    await setRate("1", "15", "bogus");
    expect(await rounding.currentRate()).toEqual({
      increment: 15,
      mode: "nearest",
    });
    await setRate("1", "15", "up");
    expect(await rounding.currentRate()).toEqual({ increment: 15, mode: "up" });
  });

  it("billedFor: all-null when rounding is off", async () => {
    expect(await rounding.billedFor(960)).toEqual({
      billed: null,
      increment: null,
      mode: null,
    });
  });

  it("recomputeEntry: no-op for a missing id", async () => {
    await setRate("1", "15", "nearest");
    await rounding.recomputeEntry(999); // must not throw
  });

  it("recomputeEntry: stamps the billed triple under the current rate", async () => {
    await setRate("1", "15", "nearest");
    const e = await entries.create({
      description: "t",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    expect(e.billed).toBe(900);
    // Change the rate, then recompute the single entry.
    await setRate("1", "30", "up");
    await rounding.recomputeEntry(e.id);
    const rows = await billedRows();
    expect(rows).toEqual([
      { id: e.id, billed: 1800, billed_increment: 30, billed_mode: "up" },
    ]);
  });

  it("recomputeGroup: recomputes only the given ids; empty is a no-op", async () => {
    await setRate("1", "15", "nearest");
    const a = await entries.create({
      description: "a",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    const b = await entries.create({
      description: "b",
      startedAt: "2026-10-02T10:00:00+02:00",
      duration: 1740,
    });
    await setRate("1", "15", "up");
    await rounding.recomputeGroup([a.id]);
    const rows = await billedRows();
    expect(rows).toEqual([
      { id: a.id, billed: 1800, billed_increment: 15, billed_mode: "up" },
      // b was not in the group: its snapshot is untouched.
      { id: b.id, billed: 1800, billed_increment: 15, billed_mode: "nearest" },
    ]);
    await rounding.recomputeGroup([]); // no-op
  });

  it("recomputeDay: recomputes only the entries of the given day", async () => {
    await setRate("1", "15", "nearest");
    const a = await entries.create({
      description: "a",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    const b = await entries.create({
      description: "b",
      startedAt: "2026-10-03T09:00:00+02:00",
      duration: 960,
    });
    await setRate("1", "15", "up");
    await rounding.recomputeDay("2026-10-02");
    const rows = await billedRows();
    expect(rows).toEqual([
      { id: a.id, billed: 1800, billed_increment: 15, billed_mode: "up" },
      // Different day: untouched.
      { id: b.id, billed: 900, billed_increment: 15, billed_mode: "nearest" },
    ]);
  });

  it("recomputeAll: full sweep under the current rate, returns the count", async () => {
    await setRate("1", "15", "nearest");
    await entries.create({
      description: "a",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    await entries.create({
      description: "b",
      startedAt: "2026-10-02T10:00:00+02:00",
      duration: 1740,
    });
    await setRate("1", "15", "up");
    const count = await rounding.recomputeAll();
    expect(count).toBe(2);
    const rows = await billedRows();
    expect(rows).toEqual([
      { id: rows[0].id, billed: 1800, billed_increment: 15, billed_mode: "up" },
      { id: rows[1].id, billed: 1800, billed_increment: 15, billed_mode: "up" },
    ]);
  });

  it("recomputeAll with rounding off clears the snapshot, returns the count", async () => {
    await setRate("1", "15", "nearest");
    await entries.create({
      description: "a",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    await setRate("0", "15", "nearest");
    const count = await rounding.recomputeAll();
    expect(count).toBe(1);
    const rows = await billedRows();
    expect(rows).toEqual([
      {
        id: rows[0].id,
        billed: null,
        billed_increment: null,
        billed_mode: null,
      },
    ]);
  });

  it("staleness: a rate change marks entries stale; recompute-all clears it", async () => {
    await setRate("1", "15", "nearest");
    const a = await entries.create({
      description: "a",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    expect(isStale(a, await rounding.currentRate())).toBe(false);
    // Change the rate: the stored snapshot is now stale (no automatic sweep).
    await setRate("1", "30", "nearest");
    const current = await rounding.currentRate();
    expect(isStale(a, current)).toBe(true);
    // The manual sweep clears the staleness.
    await rounding.recomputeAll();
    const fresh = (await entries.listAll())[0];
    expect(isStale(fresh, current)).toBe(false);
    // 960s (16 min) at a 30-min increment, nearest: tie-ish -> 30 min.
    expect(fresh.billed).toBe(1800);
    expect(fresh.billedIncrement).toBe(30);
    expect(fresh.billedMode).toBe("nearest");
  });

  it("regression: a fresh install that only toggled rounding still recomputes", async () => {
    // The reported bug: the settings UI persisted only `roundingEnabled`, so
    // the strict rate read saw a misconfigured (null) rate and the sweep
    // cleared the snapshots instead of stamping them — the rounded-time
    // indicator never appeared. AppSettings now persists the full row on
    // enable and self-heals an existing incomplete row on load.
    await settings.set("roundingEnabled", "1");
    await entries.create({
      description: "a",
      startedAt: "2026-10-02T09:00:00+02:00",
      duration: 960,
    });
    // Boot the settings view over the same database, no user interaction.
    TestBed.inject(AppSettings);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const count = await rounding.recomputeAll();
    expect(count).toBe(1);
    const rows = await billedRows();
    // 960s (16 min) at the default 15-min increment, nearest -> 15 min.
    expect(rows).toEqual([
      {
        id: rows[0].id,
        billed: 900,
        billed_increment: 15,
        billed_mode: "nearest",
      },
    ]);
  });
});
